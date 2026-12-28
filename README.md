# 🍿 Popcorn Counter

A browser app that listens to your popcorn through the microphone, counts every pop and tells you when to take it off the heat before it burns.

Enter how many grams of kernels you're popping, put your phone next to the pot or microwave and press **Start listening**. You get:

- the number of pops and the **share of kernels that have popped**
- live stats: pops per second now and at the peak, time of the first pop, time since the last pop
- a **pops-per-second chart** of the whole batch
- an **alarm** (banner, beep and vibration) when it's time to stop. It goes off when the first of these happens:
  - a set share of the kernels has popped (default 85%)
  - after the peak, a gap between pops reaches a set length (default 2.5 s, the classic "2–3 seconds between pops" rule; small batches need a longer gap)
  - an S-curve fitted to the pops so far says about 97% of the batch has popped. This doesn't depend on knowing the kernel count or catching every pop.

  "After the peak" is judged from the S-curve fit over all pops, not from a few seconds of rate data. That way a random cluster among the first sparse pops, or a few false detections, can't set off the alarm early.
- **detection by a small neural network**, trained to tell pops from talking, dishes, cutlery, running water and fans
- a history of previous batches, stored only in your browser

There's also a **demo** with a simulated batch made of real pops, so you can try it without a stove.

You can also **record the sound** of a batch and save it as a WAV file, to collect training data for the detector.

Everything runs locally in the browser. Audio is never uploaded, and only recorded if you turn that on.

## How the detection works

Everything is in [`js/detector.js`](js/detector.js), about 400 lines of plain JavaScript that run on the audio thread:

1. The microphone signal is resampled to 16 kHz.
2. Every 5 ms, a spectrum with 40 mel bands is computed, and each band's slowly changing background level is subtracted. Hum, fans and the microphone's volume mostly drop out here.
3. A small convolutional network (21,733 weights, 57 KB) rates how much each 5 ms step sounds like a pop. It looks about 160 ms into the past and the future, so pops are reported about 0.2 s late.
4. Peaks in that rating above the threshold count as pops. Two pops within 35 ms count as one.

### How it was trained

Two recordings, popcorn in a pot and in a microwave, contain only popping. [`ml/extract_pops.py`](ml/extract_pops.py) cuts out 142 clean single pops. [`ml/synth.py`](ml/synth.py) then mixes endless new four-second scenes from them: pops at random times, volumes, pitches and room echoes, over real recordings of kitchens, everyday noise and speech. Part of the scenes use untouched stretches of the two recordings. Quiet clicks after a pop, usually popcorn bouncing off the lid, are deliberately not labelled as pops.

### How well it works

Tested with the real browser code on 110 simulated one-minute scenes: 60 batches of popcorn and 50 scenes without any. The background sounds come from people, kitchens and clips that were not used in training. The pops do come from the two training recordings, see below.

| | v0.1 (hand-written rules) | Now |
|---|---|---|
| Pops found | 79–93% | 90–96% |
| Counted pops that are real | 30–38% | 84–88% |
| Total count compared with the truth | 2.5–2.6× | 1.03–1.14× |
| False pops per minute without popcorn | 158 | 5 |
| Stop alarm went off during a batch | 39 of 60 | 60 of 60 |
| … with more than 15% still to pop | 4 | 1 |
| Stop alarm without any popcorn | 14 of 50 | 0 of 50 |

Hardest are clattering dishes and cutlery (18 false pops per minute), chopping and drawers (8), and an extractor hood over a burner (9).

**A pot or microwave it has never heard** is harder. To estimate that, two extra models were trained on only one of the recordings and tested with pops from the other. Trained on the pot, a model found 79% of the microwave pops. Trained on the microwave, it found 51% of the pot pops. The published model learned from both, but in another kitchen it may miss some pops. In that case, raise the sensitivity. The stop alarm doesn't depend on catching every pop.

On the full original recordings there is no exact count to compare with, only a rule-based estimate: 202 of 209 estimated pops were found in the pot recording (260 counted in total) and 132 of 141 in the microwave recording (177 counted).

## Numbers used

- **Kernels per gram:** supplier spec sheets list butterfly popcorn at about 50–74 kernels per 10 g and mushroom popcorn at about 42–62 per 10 g. The app uses **6.5/g** (butterfly) and **5.2/g** (mushroom). You can also enter your own figure.
- **Microwave bags:** the label weight includes fat and salt. The app assumes **70%** of it is kernels.
- **Unpopped kernels:** a [Purdue study](https://www.sciencedaily.com/releases/2005/04/050415112829.htm) of 14 brands found 4–47% left unpopped, so 100% is never reached.

## Running it locally

The microphone and AudioWorklet only work on `https://` or `localhost`, not from a `file://` URL. Serve the folder with any static server:

```sh
python -m http.server 8000
# then open http://localhost:8000
```

There's no build step and there are no dependencies.

## Training the model yourself

You need Python 3.10+, [ffmpeg](https://ffmpeg.org) and, for the tests, [Node.js](https://nodejs.org). Put the recordings and datasets in place as described in [`data/README.md`](data/README.md), then:

```sh
pip install -r requirements.txt
python ml/extract_pops.py        # cut single pops out of the recordings
python -I ml/prepare_noise.py    # convert the noise and speech datasets
python ml/train.py               # needs no graphics card
python ml/export.py              # writes model/pop-model.json
```

Tests:

```sh
python tests/parity_reference.py && node tests/parity.mjs   # JavaScript and Python agree
python ml/make_tests.py                                     # build the test scenes
node tests/evaluate.mjs final model/pop-model.json && node tests/report.mjs final
node tests/recordings.mjs                                   # the two full recordings
```

To make it better, the most useful thing is more recordings of popcorn in other pots, microwaves and rooms, with as little other noise as possible. Turn on **Record the sound** in the app, enter the grams (they end up in the file name), save the file to `data/raw/` and add it to `SOURCES` in `ml/extract_pops.py`.

## Hosting on GitHub Pages

1. Push this repository to GitHub. GitHub Pages on a free plan needs a public repository.
2. In the repository, go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Source: Deploy from a branch**, **Branch: `main`**, folder **`/ (root)`**, then **Save**.
4. After a minute the app is live at `https://<your-user>.github.io/popcorn-counter/`.

GitHub Pages serves over HTTPS, so microphone access works on phones too.
