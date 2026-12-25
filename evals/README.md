# Routing eval sets

## dev and test (`data/routing_dev.jsonl`, `data/routing_test.jsonl`)

180 hand-written prompts, built so that length says little about difficulty.

- Three labels. `simple`: small talk, a single fact or a one-line fix, however much text surrounds it. `moderate`: one bounded task. `complex`: multi-step design, proof or diagnosis, or a decision that weighs alternatives under constraints.
- Three length bands, recorded in each row: `short` (up to 60 characters), `medium` (80 to 130), `long` (200 or more).
- 20 prompts in every label and band cell, so short hard prompts and long easy ones are as common as the reverse. Within a band, harder prompts still tend to run a little longer.
- Each cell is split in half by the SHA-256 of the prompt text: 10 to dev, 10 to test.

The classifier's word lists and weights were tuned by looking at dev errors only. Test was scored after tuning finished and nothing was changed afterwards. If you change the classifier, keep to that: print errors for dev, and read only the totals for test.

What this does not establish: the same author (an AI assistant) wrote both splits and then the classifier, so test is held out from tuning but not independent of the person who chose the cues. The prompts are not sampled from traffic and have one annotator. Expect lower accuracy on real requests.

## Earlier set (`data/routing_golden.jsonl`)

The 90 prompts used before this change. They were written separately and were not used for tuning. Length and label are strongly linked in this set.
