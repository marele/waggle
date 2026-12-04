# Third-party notices

Waggle’s code is distributed under the [MIT licence](LICENSE). The assets below retain their respective licences.

| Component and version | Licence and copyright | Upstream source | Files in Waggle |
|---|---|---|---|
| Inter Variable 4.001, revision `9221beed3` | SIL Open Font License 1.1 · Copyright (c) 2016 The Inter Project Authors | [Inter source at the recorded revision](https://github.com/rsms/inter/tree/9221beed3) | [Webfont](console/client/inter.woff2), [full OFL text](licenses/OFL-Inter.txt) |
| flag-icons 7.6.0 | MIT · Copyright (c) 2013 Panayiotis Lipiridis | [flag-icons 7.6.0](https://github.com/lipis/flag-icons/tree/v7.6.0/flags/4x3) | [Flag SVGs](console/src/flags.js) |
| world-atlas `countries-110m.json`, exact input version unrecorded | ISC · Copyright 2013-2019 Michael Bostock | [world-atlas 2.0.2 dataset and documentation](https://github.com/topojson/world-atlas/tree/v2.0.2#countries-110mjson) | [World map dot grid](console/client/world.json) |
| Natural Earth 1:110m Admin 0 country boundaries, via world-atlas | Public domain · Natural Earth credits Tom Patterson, Nathaniel Vaughn Kelso and contributors | [Natural Earth data](https://www.naturalearthdata.com/downloads/110m-cultural-vectors/110m-admin-0-countries/), [public-domain terms](https://www.naturalearthdata.com/about/terms-of-use/) | [World map dot grid](console/client/world.json) |

## How Waggle uses these assets

- **Inter** ships as a Latin subset of Inter Variable fixed at the Display optical size, under its own name; the font declares no Reserved Font Name. The full OFL text is in [licenses/OFL-Inter.txt](licenses/OFL-Inter.txt).
- **flag-icons** provides the 4:3 country flags. Flags over 4 KB were re-encoded as 80 × 60 PNGs inside their SVG wrappers. The MIT notice is below and in `console/src/flags.js`.
- **The world map** is a 180 × 76 equirectangular dot grid covering latitudes 84° to −58°. A cell whose centre falls inside a country polygon is marked as land and tagged with the country’s ISO 3166-1 alpha-2 code where matched. The world-atlas ISC notice is below. world-atlas 2.0.2 documents Natural Earth 4.1.0 as its source. Waggle’s derived grid does not record the exact world-atlas or Natural Earth version used to generate it.
- **Runtime dependencies.** The console, collector and browser scripts use Waggle’s own modules and platform APIs. Wrangler and its npm dependencies are install and development tooling. TopoJSON is the source data format for the grid.

## flag-icons MIT licence

```text
The MIT License (MIT)

Copyright (c) 2013 Panayiotis Lipiridis

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## world-atlas ISC licence

```text
Copyright 2013-2019 Michael Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```
