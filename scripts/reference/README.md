# Indicator reference values

`generate.py` computes reference values for every indicator from the candle fixtures in
`src/indicators/fixtures/`. It uses TA-Lib where TA-Lib implements the indicator and direct,
loop-based Python versions of the published formulas for the rest. `src/indicators/reference.test.ts`
checks tickr against these values on every `npm test`, so Python is only needed to regenerate them:

```sh
python3 -m venv .venv && .venv/bin/pip install TA-Lib numpy
.venv/bin/python -I scripts/reference/generate.py src/indicators/fixtures
```

Indicators listed under `seeded` start differently from TA-Lib by convention (tickr follows Pine:
ATR counts the first bar's range, MACD shows each line as soon as it exists) and are compared only
after the warm-up.
