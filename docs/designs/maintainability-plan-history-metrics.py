#!/usr/bin/env python3
"""History metrics for the AgentConnect refactor. Needs only git and a clone with history.

Usage, from the repo root: python3 docs/designs/maintainability-plan-history-metrics.py 2026-12-01 2026-12-28 [--replay]
Dates are inclusive and in UTC. --replay adds the conflict replay, which takes a few minutes.
"""
import re
import subprocess
import sys

since, until = sys.argv[1:3]
DAEMON = 'packages/daemon/src/daemon.ts'
# After M1, M3 or M4 move these files, update the paths below.
M1_FILES = {
    'packages/control-plane/src/persistence/ports.ts',
    'packages/control-plane/src/http/dto/index.ts',
    'packages/control-plane/src/http/routes/agents.ts',
    'packages/web/src/lib/api.ts',
}
DTO = 'packages/control-plane/src/http/dto/'
WEB_API = 'packages/web/src/lib/api'
WEB_PAGES = 'packages/web/src/components/console/'
WEB_LIB = 'packages/web/src/lib/'
TOO_BIG = 100_000  # bytes; about 25,000 tokens at an assumed 4 bytes per token
TEST = re.compile(r'\.(test|spec|e2e)\.|(^|/)(test|tests|fixtures|testing|__mocks__)/')


def git(*args, stdin=None):
    return subprocess.run(['git', *args], input=stdin, capture_output=True).stdout


def is_source(path):
    return (path.startswith('packages/') and re.search(r'\.(ts|tsx|mts)$', path)
            and not TEST.search(path) and not path.endswith('.d.ts') and 'generated' not in path)


def share(label, hits, total):
    print(f'{label}: {hits} of {total} ({100 * hits / total:.0f}%)' if total else f'{label}: none')


log = git('log', '--first-parent', '--no-merges', '--no-renames', '--name-only',
          f'--since={since}T00:00:00Z', f'--until={until}T23:59:59Z', '--format=@@%H|%ct|%s').decode()
commits = []
for block in log.split('@@')[1:]:
    head, *names = block.strip().split('\n')
    sha, when, title = head.split('|', 2)
    commits.append((sha, int(when), title, [n for n in names if n and is_source(n)]))

# Size of every touched source file just before the commit.
keys = sorted({(c[0], f) for c in commits for f in c[3]})
raw = git('cat-file', '--batch', stdin='\n'.join(f'{s}^:{f}' for s, f in keys).encode() + b'\n')
lines, size, at = {}, {}, 0
for key in keys:
    end = raw.index(b'\n', at)
    header, at = raw[at:end], end + 1
    if header.endswith(b'missing'):
        lines[key] = size[key] = 0
        continue
    size[key] = int(header.split()[-1])
    lines[key] = raw[at:at + size[key]].count(b'\n')
    at += size[key] + 1

work = [c for c in commits if c[3] and re.match(r'(fix|feat)[(!:]', c[2])]
fixes = [c for c in work if c[2].startswith('fix')]
print(f'{len(commits)} commits, {len(work)} fix or feat with source, {len(fixes)} fixes')


def upper_quartile(rows):
    totals = sorted(sum(lines[(c[0], f)] for f in c[3]) for c in rows)
    return totals[len(totals) // 2], totals[3 * len(totals) // 4]


print('lines in files a fix touches, median and upper quartile:', *upper_quartile(fixes))
print('  same, fixes that avoid daemon.ts:', *upper_quartile([c for c in fixes if DAEMON not in c[3]]))
for label, gone in (('', set()), (' if M1 files were split', M1_FILES),
                    (' and daemon.ts too', M1_FILES | {DAEMON})):
    share('fixes touching a file over 100 KB' + label,
          sum(any(size[(c[0], f)] > TOO_BIG and f not in gone for f in c[3]) for c in fixes), len(fixes))


def touching(rows, prefix):
    return [c for c in rows if any(f.startswith(prefix) for f in c[3])]


share('all commits touching daemon.ts', len(touching(commits, DAEMON)), len(commits))
daemon = touching(work, 'packages/daemon/src/')
share('daemon fix/feat touching daemon.ts', len(touching(daemon, DAEMON)), len(daemon))
web = touching(work, 'packages/web/src/')
share('web fix/feat touching page code and lib', len(touching(touching(web, WEB_PAGES), WEB_LIB)), len(web))
dto = touching(work, DTO)
share('DTO fix/feat also editing the web copy', len(touching(dto, WEB_API)), len(dto))

if '--replay' in sys.argv:
    # Would each change conflict on the main branch as it stood three days earlier?
    trunk = [l.split() for l in git('log', '--first-parent', '--format=%ct %H').decode().splitlines()]
    hit = hot = big_only = 0
    for sha, when, _, _ in commits:
        base = next(s for t, s in trunk if int(t) <= when - 3 * 86400)
        out = git('merge-tree', '--write-tree', '--messages', f'--merge-base={sha}^', base, sha).decode()
        bad = {l.rsplit(' in ', 1)[1] for l in out.splitlines() if l.startswith('CONFLICT (content)')}
        bad = {f for f in bad if is_source(f)}
        hit += bool(bad)
        hot += DAEMON in bad
        big_only += bool(bad) and bad <= M1_FILES | {DAEMON}
    share('replays conflicting in source', hit, len(commits))
    share('replays conflicting in daemon.ts', hot, len(commits))
    share('replays conflicting only in daemon.ts or M1 files', big_only, len(commits))
