import { describe, expect, it } from "vitest";
import { parseArxivResponse } from "../../src/tools/arxiv-research.tools.js";

const ENTRY = `<?xml version='1.0' encoding='UTF-8'?>
<feed xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2012.12104v1</id>
    <title>A Deep Reinforcement
      Learning Approach</title>
    <updated>2020-12-09T05:08:41Z</updated>
    <link href="https://arxiv.org/abs/2012.12104v1" rel="alternate" type="text/html"/>
    <link href="https://arxiv.org/pdf/2012.12104v1" rel="related" type="application/pdf" title="pdf"/>
    <summary>Ramp metering &amp; traffic.</summary>
    <category term="cs.CV" scheme="http://arxiv.org/schemas/atom"/>
    <category term="cs.AI" scheme="http://arxiv.org/schemas/atom"/>
    <published>2020-12-09T05:08:41Z</published>
    <arxiv:primary_category term="cs.CV"/>
    <author><name>Bing Liu</name></author>
  </entry>
</feed>`;

const ERROR = `<?xml version='1.0' encoding='UTF-8'?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>https://arxiv.org/api/errors#max_results_must_be_non-negative</id>
    <title>Error</title>
    <summary>max_results must be non-negative</summary>
    <author><name>arXiv api core</name></author>
  </entry>
</feed>`;

describe("parseArxivResponse", () => {
  it("reads a real entry, with one author and one-line title", () => {
    expect(parseArxivResponse(ENTRY)).toEqual([
      {
        arxiv_id: "2012.12104",
        title: "A Deep Reinforcement Learning Approach",
        authors: ["Bing Liu"],
        abstract: "Ramp metering & traffic.",
        categories: ["cs.CV", "cs.AI"],
        primary_category: "cs.CV",
        published: "2020-12-09T05:08:41Z",
        updated: "2020-12-09T05:08:41Z",
        pdf_url: "https://arxiv.org/pdf/2012.12104v1",
        abs_url: "https://arxiv.org/abs/2012.12104",
      },
    ]);
  });

  it("throws arXiv's own message for an error entry instead of returning it as a paper", () => {
    expect(() => parseArxivResponse(ERROR)).toThrow("arXiv API error: max_results must be non-negative");
  });
});
