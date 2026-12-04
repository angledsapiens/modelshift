# A small app that calls DeepInfra's OpenAI-compatible API, as many apps do.
import os
from openai import OpenAI

client = OpenAI(
    base_url="https://api.deepinfra.com/v1/openai",
    api_key=os.environ["DEEPINFRA_API_KEY"],
)

SUMMARISER = "google/gemma-2-9b-it"
CLASSIFIER = "meta-llama/Meta-Llama-3-8B-Instruct"
EXTRACTOR = "google/gemma-3-12b-it"


def ask(model: str, prompt: str) -> str:
    resp = client.chat.completions.create(
        model=model,
        messages=[{"role": "user", "content": prompt}],
    )
    return resp.choices[0].message.content
