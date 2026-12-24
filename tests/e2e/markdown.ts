/** Synthetic Markdown shared by the canvas and attachment readers. */
export const stations = [
  '| Station | Shift | Units | Efficiency | Notes |',
  '| :--- | :---: | ---: | ---: | --- |',
  '| **Orchid** | AM | 1,203 | 98.4% | See [report](https://example.invalid/report) |',
  '| Elm \\| Ash | PM | 870 | 91.2% | ![map](https://example.invalid/p.png) |',
  `| \`Pine\` | PM | 510 | 85.0% | ${'abcdefghijklmnopqrstuv'.repeat(3)} |`,
].join('\n')

export const weeklyTotals = [
  'Week | Units | Shift | Yield',
  '---: | ---: | :---: | ---:',
  ...Array.from({ length: 15 }, (_, i) => `${i + 1} | ${850 + i} | AM | 91.2%`),
].join('\n')
