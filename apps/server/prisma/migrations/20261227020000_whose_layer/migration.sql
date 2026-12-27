-- Whether a review's layer comes from somebody's fork, as GitHub said. Empty for those already there: an order to an
-- agent that has to do with one asks GitHub first.
ALTER TABLE "ReviewLayer" ADD COLUMN "fork" BOOLEAN;
