# Routing eval sets

## dev and test (`data/routing_dev.jsonl`, `data/routing_test.jsonl`)

Three labels. `simple`: small talk, a single fact or a one-line fix, however much text surrounds it. `moderate`: one bounded task or explanation. `complex`: multi-step design, proof or diagnosis, a quantitative puzzle, or a question that has to weigh contested positions.

Each row has a `source`:

- `oasst1`: 476 first messages in English from the [OpenAssistant conversations](https://huggingface.co/datasets/OpenAssistant/oasst1) release (Apache-2.0, revision `fdf72ae0`), typed by volunteers in 2023. 480 were drawn with a fixed seed, 80 from each of six length bands between 10 and 400 characters; 4 with sexual, unsafe or crisis content were dropped. `id` is the original message id. All were labelled before any classifier was run on them.
- `written`: prompts written by an AI assistant for this eval, including 20 long but easy ones added because real ones are rare.

The two views in the report:

- `human`: every `oasst1` row, 238 per split, divided by the SHA-256 of the message id. Length and label are correlated here, as they are in real use.
- `lengthMatched`: rows with a `triple`. For each `complex` prompt the closest unused `simple` and `moderate` prompts within 8% of its length were picked. 31 triples per split, 186 prompts in all. Written prompts that found no partner were removed.

Two kinds of length baseline are fitted on dev: two cut-offs (once for accuracy, once for mean recall) and the majority label of the 9 dev prompts nearest in length, which can catch patterns that cut-offs miss.

## Fitting

`npm run eval:fit -- --write` cross-validates 12 settings on dev, fits the chosen one and writes `src/router/weights.ts`. It never opens the test file. Test was scored once with the final weights and nothing was changed afterwards. If you change the features, keep to that.

What this does not establish:

- One annotator, an AI assistant, labelled everything. Many `simple`/`moderate` calls are arguable.
- That annotator read the test prompts in order to label them, and later wrote the cue list. Suspect cues were removed when they matched nothing in dev, but test is held out from the fitting, not from the author.
- 93 and 238 prompts are small sets. The difference between 0.685 and 0.681 on `human` means nothing.
- The adjustments for long conversations and long contexts are not measured.

## Earlier set (`data/routing_golden.jsonl`)

The first 90 prompts used in this repo. They were written separately and were not used for tuning. Length and label are strongly linked in this set.
