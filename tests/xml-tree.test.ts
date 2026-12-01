import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArxivEntries, parseEpmcItem } from '../src/server/academic-graph.js';
import { extractEpmcXmlContext } from '../src/server/citation-stance.js';

test('parseArxivEntries and parseEpmcItem decode XML entities, CDATA, nested tags, and reject <!ENTITY payloads', () => {
  const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2405.12345v2</id>
    <published>2024-05-19T12:00:00Z</published>
    <title type="html">KV &amp; <i>Cache</i> &#39;Opt&#39; &ndash; CO<sub>2</sub></title>
    <summary><![CDATA[Checks x < y & z in <raw> text]]></summary>
    <author><arxiv:affiliation>MIT</arxiv:affiliation><name>Alice &amp; Bob</name></author>
    <arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">10.1145/3600006.3613165</arxiv:doi>
  </entry>
</feed>`;
  const entries = parseArxivEntries(atomXml);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].publishedDate, '2024-05-19');
  assert.equal(entries[0].paper.title, "KV & Cache 'Opt' – CO2");
  assert.equal(entries[0].paper.abstract, 'Checks x < y & z in <raw> text');
  assert.deepEqual(entries[0].paper.authors, ['Alice & Bob']);
  assert.equal(entries[0].paper.doi, '10.1145/3600006.3613165');

  const lolXml =
    '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><feed><entry><id>http://arxiv.org/abs/2405.12345</id><title>&lol2;</title><author><name>A</name></author></entry></feed>';
  assert.deepEqual(parseArxivEntries(lolXml), []);

  const epmc = parseEpmcItem({
    pmid: '12345',
    title: 'Effects of <i>in vivo</i> &amp; CO<sub>2</sub> when p < 0.05',
    abstractText: '<h4>Methods</h4><p>Tested &apos;A&apos; &lt; 0.05.</p>',
    authorString: 'Jane Doe'
  });
  assert.equal(epmc?.title, 'Effects of in vivo & CO2 when p < 0.05');
  assert.equal(epmc?.abstract, "Methods Tested 'A' < 0.05.");
});

test('extractEpmcXmlContext parses JATS with standard DOCTYPE, nested inline markup/entities, and rejects <!ENTITY', () => {
  const jats = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE article PUBLIC "-//NLM//DTD JATS (Z39.96) Journal Archiving and Interchange DTD v1.2 20190208//EN" "JATS-archivearticle1.dtd">
<article>
  <body>
    <sec sec-type="results">
      <title>Weight Outcomes</title>
      <sec>
        <title>Subgroup A</title>
        <p>In <italic>post-hoc</italic> analysis<sup><xref rid="b0 b1">[1]</xref></sup>, semaglutide &amp; placebo differed by 14.9% &ndash; p &lt; 0.001.</p>
      </sec>
    </sec>
  </body>
  <back>
    <ref-list>
      <ref id="b1"><element-citation><person-group><name><surname>Wilding</surname></name></person-group><year>2021</year></element-citation></ref>
    </ref-list>
  </back>
</article>`;
  const hit = extractEpmcXmlContext(jats, '', undefined, 'Wilding', 2021);
  assert.equal(hit?.section, 'Results');
  assert.ok(
    hit?.context.includes('In post-hoc analysis') &&
      hit.context.includes('semaglutide & placebo differed by 14.9% – p < 0.001.')
  );
  const lolJats =
    '<!DOCTYPE article [<!ENTITY x "boom">]><article><body><sec><title>Results</title><p>Context &x; <xref rid="b1">1</xref> corroborates outcome.</p></sec></body><back><ref-list><ref id="b1"><pub-id>33567185</pub-id></ref></ref-list></back></article>';
  assert.equal(extractEpmcXmlContext(lolJats, '33567185', undefined, 'Wilding', 2021), undefined);
});
