-- A generic webhook may post only its run's reply, instead of an anchor with the reply in its thread.
-- AlterTable
ALTER TABLE "hook_def" ADD COLUMN     "replyAsPost" BOOLEAN NOT NULL DEFAULT false;
