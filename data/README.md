# Data

| Path | In git | What |
|---|---|---|
| `pops.npz` | yes | Single pops cut out of the recordings by `ml/extract_pops.py` |
| `raw/` | no | The two original recordings: popcorn in a pot, popcorn in a microwave |
| `external/` | no | Downloaded sound datasets, see below |
| `build/` | no | Everything the scripts generate |

Datasets, saved under these exact names (the scripts read the archives directly):

| File | Source | Licence |
|---|---|---|
| `external/kitchen20/k.zip` | [Kitchen20](https://github.com/marc-moreaux/kitchen20) (repository zip) | Apache-2.0 |
| `external/esc50/e.zip` | [ESC-50](https://github.com/karolpiczak/ESC-50) (repository zip) | CC BY-NC, **non-commercial** |
| `external/speech/s.tar.gz` | [Mini LibriSpeech dev-clean-2](https://www.openslr.org/31/) | CC BY 4.0 |

On Windows, a few German sentences are also generated with the built-in text-to-speech voice.
