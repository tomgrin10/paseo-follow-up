raw: 23
gzip: 21

Merge train 2.9.0-b accounting for PR #1049: Catch up deals an agent's ask only while it asks. Measured in the train (step over the previous merge): +23 raw / +21 gzip. The PR passed on its own inside its free GROWTH_ALLOWANCE; a train gets one allowance for all its PRs, so this file names the part this PR used.
