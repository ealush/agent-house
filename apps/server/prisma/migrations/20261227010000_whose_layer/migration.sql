-- Whether a review's layer comes from somebody's fork. Empty for those already there: not known until their next
-- sync, and an order to an agent treats them as a fork's until then.
ALTER TABLE "ReviewLayer" ADD COLUMN "fork" BOOLEAN;
