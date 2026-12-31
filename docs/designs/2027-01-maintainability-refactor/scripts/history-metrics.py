#!/usr/bin/env python3
"""Measure how large and how shared the files are that AgentConnect changes touch.

Reads the first-parent history of the current branch between two dates and prints the
figures the maintainability plan tracks. Needs only git and a clone with full history.

Usage, from the repository root:

    python3 path/to/history-metrics.py SINCE UNTIL [--replay]

SINCE and UNTIL are inclusive UTC dates, such as 2026-12-01. --replay also replays each
change onto the main branch as it stood three days earlier, which takes a few minutes.
"""

import argparse
import re
import subprocess
from collections.abc import Callable, Iterable
from dataclasses import dataclass

DAEMON_FILE = 'packages/daemon/src/daemon.ts'
DAEMON_SOURCE = 'packages/daemon/src/'
WEB_SOURCE = 'packages/web/src/'
WEB_PAGES = 'packages/web/src/components/console/'
WEB_LIBRARY = 'packages/web/src/lib/'
WEB_API_COPY = 'packages/web/src/lib/api'
CONTROL_PLANE_SHAPES = 'packages/control-plane/src/http/dto/'

# Keep these paths in step with the plan: milestones M1, M3 and M4 move the files they name.
FIRST_SPLIT_FILES = frozenset(
    {
        'packages/control-plane/src/persistence/ports.ts',
        'packages/control-plane/src/http/dto/index.ts',
        'packages/control-plane/src/http/routes/agents.ts',
        'packages/web/src/lib/api.ts',
    }
)

# About 25,000 tokens at four bytes a token: more than a reader takes in at once.
OVERSIZED_BYTES = 100_000
REPLAY_LAG_SECONDS = 3 * 24 * 60 * 60

SOURCE_SUFFIX = re.compile(r'\.(ts|tsx|mts)$')
TEST_PATH = re.compile(r'\.(test|spec|e2e)\.|(^|/)(test|tests|fixtures|testing|__mocks__)/')
FIX_OR_FEATURE_TITLE = re.compile(r'(fix|feat)[(!:]')
COMMIT_MARKER = '@@'
CONFLICT_PREFIX = 'CONFLICT (content)'


@dataclass(frozen=True)
class Commit:
    """One commit on the main branch, with the source files it changed."""

    sha: str
    committed_at: int
    title: str
    source_files: tuple[str, ...]

    def is_fix_or_feature(self) -> bool:
        """Whether the title marks a fix or a feature that changed source."""
        return bool(self.source_files) and FIX_OR_FEATURE_TITLE.match(self.title) is not None

    def is_fix(self) -> bool:
        """Whether the commit is a fix that changed source."""
        return self.is_fix_or_feature() and self.title.startswith('fix')

    def touches(self, path_prefix: str) -> bool:
        """Whether any changed source file starts with the prefix."""
        return any(path.startswith(path_prefix) for path in self.source_files)


@dataclass(frozen=True)
class FileSize:
    """How big a file was just before a commit changed it."""

    line_count: int
    byte_count: int


FileSizes = dict[tuple[str, str], FileSize]
MISSING_FILE = FileSize(line_count=0, byte_count=0)


def run_git(*arguments: str, standard_input: bytes | None = None, allow_failure: bool = False) -> bytes:
    """Run git and return its output, raising when git fails unless the caller expects it to."""
    result = subprocess.run(['git', *arguments], input=standard_input, capture_output=True, check=not allow_failure)

    return result.stdout


def is_source(path: str) -> bool:
    """Whether the path is hand-written package source, not a test, a declaration or generated code."""
    if not path.startswith('packages/') or SOURCE_SUFFIX.search(path) is None:
        return False

    return TEST_PATH.search(path) is None and not path.endswith('.d.ts') and 'generated' not in path


def read_commits(since: str, until: str) -> list[Commit]:
    """Read the non-merge commits on the main branch between two inclusive UTC dates, newest first."""
    log = run_git(
        'log',
        '--first-parent',
        '--no-merges',
        '--no-renames',
        '--name-only',
        f'--since={since}T00:00:00Z',
        f'--until={until}T23:59:59Z',
        f'--format={COMMIT_MARKER}%H|%ct|%s',
    ).decode()
    commits = []

    for entry in log.split(COMMIT_MARKER)[1:]:
        header, *changed_paths = entry.strip().split('\n')
        sha, committed_at, title = header.split('|', 2)
        source_files = tuple(path for path in changed_paths if path and is_source(path))
        commits.append(Commit(sha=sha, committed_at=int(committed_at), title=title, source_files=source_files))

    return commits


def read_file_sizes(commits: Iterable[Commit]) -> FileSizes:
    """Measure every changed source file as it stood in the parent of the commit that changed it."""
    keys = sorted({(commit.sha, path) for commit in commits for path in commit.source_files})
    request = '\n'.join(f'{sha}^:{path}' for sha, path in keys).encode() + b'\n'
    response = run_git('cat-file', '--batch', standard_input=request)
    sizes: FileSizes = {}
    offset = 0

    for key in keys:
        header_end = response.index(b'\n', offset)
        header = response[offset:header_end]
        offset = header_end + 1

        if header.endswith(b'missing'):
            sizes[key] = MISSING_FILE
            continue

        byte_count = int(header.split()[-1])
        content = response[offset : offset + byte_count]
        sizes[key] = FileSize(line_count=content.count(b'\n'), byte_count=byte_count)
        offset += byte_count + 1

    return sizes


def print_share(label: str, hits: int, total: int) -> None:
    """Print a count as a share of a total, or say that there was nothing to count."""
    if total == 0:
        print(f'{label}: none')
        return

    print(f'{label}: {hits} of {total} ({100 * hits / total:.0f}%)')


def median_and_upper_quartile(commits: Iterable[Commit], sizes: FileSizes) -> tuple[int, int]:
    """Return the median and upper quartile of the lines in the files each commit touched."""
    totals = sorted(sum(sizes[(commit.sha, path)].line_count for path in commit.source_files) for commit in commits)

    if not totals:
        raise ValueError('No fix changed source in this range, so there are no file sizes to summarize.')

    return totals[len(totals) // 2], totals[3 * len(totals) // 4]


def touches_oversized_file(commit: Commit, sizes: FileSizes, already_split: frozenset[str]) -> bool:
    """Whether the commit changed a file over the size limit, leaving out files counted as split."""
    return any(
        sizes[(commit.sha, path)].byte_count > OVERSIZED_BYTES and path not in already_split
        for path in commit.source_files
    )


def count_where(commits: Iterable[Commit], matches: Callable[[Commit], bool]) -> int:
    """Count the commits a predicate accepts."""
    return sum(1 for commit in commits if matches(commit))


def report_file_sizes(fixes: list[Commit], sizes: FileSizes) -> None:
    """Print how many lines a fix touches and how often a fix lands in an oversized file."""
    print('lines in files a fix touches, median and upper quartile:', *median_and_upper_quartile(fixes, sizes))
    fixes_outside_daemon_file = [fix for fix in fixes if DAEMON_FILE not in fix.source_files]
    print('  same, fixes that avoid daemon.ts:', *median_and_upper_quartile(fixes_outside_daemon_file, sizes))

    scenarios = (
        ('', frozenset()),
        (' if M1 files were split', FIRST_SPLIT_FILES),
        (' and daemon.ts too', FIRST_SPLIT_FILES | {DAEMON_FILE}),
    )

    for suffix, already_split in scenarios:
        oversized = count_where(fixes, lambda fix: touches_oversized_file(fix, sizes, already_split))
        print_share(f'fixes touching a file over 100 KB{suffix}', oversized, len(fixes))


def report_shared_files(commits: list[Commit], changes: list[Commit]) -> None:
    """Print how often work lands in the daemon file and in hand-kept copies."""
    print_share(
        'all commits touching daemon.ts', count_where(commits, lambda commit: commit.touches(DAEMON_FILE)), len(commits)
    )

    daemon_changes = [change for change in changes if change.touches(DAEMON_SOURCE)]
    in_daemon_file = count_where(daemon_changes, lambda change: change.touches(DAEMON_FILE))
    print_share('daemon fix/feat touching daemon.ts', in_daemon_file, len(daemon_changes))

    web_changes = [change for change in changes if change.touches(WEB_SOURCE)]
    in_pages_and_library = count_where(
        web_changes, lambda change: change.touches(WEB_PAGES) and change.touches(WEB_LIBRARY)
    )
    print_share('web fix/feat touching page code and lib', in_pages_and_library, len(web_changes))

    shape_changes = [change for change in changes if change.touches(CONTROL_PLANE_SHAPES)]
    with_web_copy = count_where(shape_changes, lambda change: change.touches(WEB_API_COPY))
    print_share('DTO fix/feat also editing the web copy', with_web_copy, len(shape_changes))


def read_main_branch_history() -> list[tuple[int, str]]:
    """Return every main branch commit as a commit time and a sha, newest first."""
    log = run_git('log', '--first-parent', '--format=%ct %H').decode()
    history = []

    for line in log.splitlines():
        committed_at, sha = line.split()
        history.append((int(committed_at), sha))

    return history


def main_branch_before(history: list[tuple[int, str]], commit: Commit) -> str:
    """Return the newest main branch commit at least the replay lag older than the given commit."""
    cutoff = commit.committed_at - REPLAY_LAG_SECONDS

    for committed_at, sha in history:
        if committed_at <= cutoff:
            return sha

    raise ValueError(f'The clone has no history from three days before {commit.sha}; fetch more history.')


def conflicting_source_files(commit: Commit, base: str) -> set[str]:
    """Return the source files that conflict when the commit is replayed onto an older main branch."""
    # merge-tree exits with 1 when it finds conflicts, which is the result being measured.
    output = run_git(
        'merge-tree', '--write-tree', '--messages', f'--merge-base={commit.sha}^', base, commit.sha, allow_failure=True
    ).decode()
    conflicts = {line.rsplit(' in ', 1)[1] for line in output.splitlines() if line.startswith(CONFLICT_PREFIX)}

    return {path for path in conflicts if is_source(path)}


def report_replay(commits: list[Commit]) -> None:
    """Print how often a change would conflict on the main branch as it stood three days earlier."""
    history = read_main_branch_history()
    oversized_files = FIRST_SPLIT_FILES | {DAEMON_FILE}
    any_conflict = in_daemon_file = only_in_oversized_files = 0

    for commit in commits:
        conflicts = conflicting_source_files(commit, main_branch_before(history, commit))

        if not conflicts:
            continue

        any_conflict += 1
        in_daemon_file += DAEMON_FILE in conflicts
        only_in_oversized_files += conflicts <= oversized_files

    print_share('replays conflicting in source', any_conflict, len(commits))
    print_share('replays conflicting in daemon.ts', in_daemon_file, len(commits))
    print_share('replays conflicting only in daemon.ts or M1 files', only_in_oversized_files, len(commits))


def parse_arguments() -> argparse.Namespace:
    """Read the date range and the replay switch from the command line."""
    parser = argparse.ArgumentParser(description='Measure the files that AgentConnect changes touch.')
    parser.add_argument('since', help='first day to include, as a UTC date such as 2026-12-01')
    parser.add_argument('until', help='last day to include, as a UTC date such as 2026-12-28')
    parser.add_argument('--replay', action='store_true', help='also replay each change onto an older main branch')

    return parser.parse_args()


def main() -> None:
    """Print the history figures for the requested date range."""
    arguments = parse_arguments()
    commits = read_commits(arguments.since, arguments.until)
    sizes = read_file_sizes(commits)
    changes = [commit for commit in commits if commit.is_fix_or_feature()]
    fixes = [change for change in changes if change.is_fix()]
    print(f'{len(commits)} commits, {len(changes)} fix or feat with source, {len(fixes)} fixes')

    report_file_sizes(fixes, sizes)
    report_shared_files(commits, changes)

    if arguments.replay:
        report_replay(commits)


if __name__ == '__main__':
    main()
