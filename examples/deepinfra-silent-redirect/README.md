# Example: DeepInfra answers retired models with a different model

When DeepInfra deprecates a model, it keeps accepting the old name and forwards requests to a replacement. The call succeeds and nothing in the response says it happened, except the `model` field. This folder is the evidence, collected on **4 December 2026** with plain HTTP requests, and what `modelshift scan` reports for an app that uses those models.

| File | What it is |
|---|---|
| [`app/app.py`](app/app.py) | A small app that calls DeepInfra's OpenAI-compatible API with three model names |
| [`evidence.json`](evidence.json) | The raw requests, responses, response headers and catalogue entries (API key omitted) |
| [`scan.txt`](scan.txt) | `modelshift scan app --live --probe --providers deepinfra` on that app |

## What we saw

| The app asks for | DeepInfra answered with | Deprecated (DeepInfra's catalogue) | HTTP status |
|---|---|---|---|
| `google/gemma-2-9b-it` | `google/gemma-3-12b-it` | 1 April 2025 | 200 |
| `meta-llama/Meta-Llama-3-8B-Instruct` | `meta-llama/Llama-4-Scout-17B-16E-Instruct` | 7 May 2026 | 200 |
| `google/gemma-3-12b-it` (control) | `google/gemma-3-12b-it` | not deprecated | 200 |

- **No error, no warning.** The redirected responses had HTTP 200 and ordinary headers: no `Deprecation`, `Sunset` or `Warning` header, and no extra field in the body. Only the response's `model` field named a different model.
- **The models are no longer in DeepInfra's OpenAI-compatible model list** (`/v1/openai/models`, 169 models), and that list has no deprecation field. A check that only reads that list can tell a model is unlisted, but not what happens to calls.
- **The replacement is a different model, not a new version of the same one.** Llama 3 8B was replaced by Llama 4 Scout, a mixture-of-experts model with 17B active parameters. Answers, formatting, speed and price can all change.

## This is documented, and it's still easy to miss

DeepInfra's [docs](https://docs.deepinfra.com/models) describe the policy: at least a week's notice, an email to recent users of the model, and, after the deprecation date, automatic forwarding of requests to a recommended replacement, so that applications don't break. DeepInfra's public catalogue (`https://api.deepinfra.com/models/list`, no key needed) records each model's `deprecated` date and `replaced_by` model.

That keeps apps running, but it changes the model under them:

- The email reaches the people using the model at the time, not necessarily whoever maintains the code later, or a CI job.
- It happens often. Of 415 models in the catalogue, 187 are deprecated, **81 of them in the 90 days before this check**, and 4 more were scheduled for December 2026 (for example `microsoft/phi-4` on 31 December, replaced by `google/gemma-4-26B-A4B-it`).
- Your monitoring sees nothing: no errors and no failed calls. The change shows up as different answers.

## What modelshift reports

`modelshift scan --live` reads DeepInfra's catalogue (no key needed) and the model list:

- **Past deprecation:** reported as **SILENTLY REDIRECTED**, with the date and the model that answers instead.
- **Scheduled deprecation:** reported as **RETIRING**, with the days left and the replacement, so you can test the replacement before the switch. `--fail-on retiring` makes CI fail on it.
- **`--probe`** also sends one 1-token request per affected model and reports which model actually answered. It needs a DeepInfra key and costs a fraction of a cent.

```
● SILENTLY REDIRECTED  meta-llama/meta-llama-3-8b-instruct
    actually served: meta-llama/Llama-4-Scout-17B-16E-Instruct
    replacement: meta-llama/Llama-4-Scout-17B-16E-Instruct
    deepinfra deprecated this model on 2026-05-07 and now forwards requests to
    "meta-llama/Llama-4-Scout-17B-16E-Instruct" (its documented policy). Calls
    still succeed, with no warning: your app is not running the model it names.
    ... Confirmed by probe: "meta-llama/Llama-4-Scout-17B-16E-Instruct" answered.
    used at: app.py:11
```

Before switching on purpose, test the replacement against your own traffic:

```bash
npx modelshift run --from deepinfra:meta-llama/Meta-Llama-3-8B-Instruct \
  --to deepinfra:meta-llama/Llama-4-Scout-17B-16E-Instruct
```

Once a model has been redirected, the "old" side of that run is the replacement too. Use your logged answers as the reference instead (`modelshift capture` keeps them), and modelshift judges the candidate against them.

## Check it yourself

```bash
# What DeepInfra's catalogue says (no key needed)
curl -s https://api.deepinfra.com/models/list \
  | jq '.[] | select(.model_name == "meta-llama/Meta-Llama-3-8B-Instruct")
        | {model_name, deprecated, replaced_by}'

# Which model answers (needs a key; look at the "model" field)
curl -s https://api.deepinfra.com/v1/openai/chat/completions \
  -H "Authorization: Bearer $DEEPINFRA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "meta-llama/Meta-Llama-3-8B-Instruct",
       "messages": [{"role": "user", "content": "Hi"}],
       "max_tokens": 5}' | jq .model
```

Results will change as DeepInfra deprecates more models. Run `npx modelshift scan --live` on your own repo to see which of your models are affected today.
