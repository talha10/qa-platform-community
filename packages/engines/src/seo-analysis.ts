import { parseDocument } from 'htmlparser2';
import { selectOne, selectAll } from 'css-select';
import { textContent } from 'domutils';
import type { Observation } from '@qa/contracts';

export interface SeoAnalysisOutput {
  title: string | null;
  metaDescription: string | null;
  h1Count: number;
  lang: string | null;
  canonical: string | null;
  robotsMeta: string | null;
  observations: Observation[];
}

export function analyzeHtmlSeo(html: string, pageUrl: string, statusCode: number): SeoAnalysisOutput {
  const nodes = parseDocument(html).children;
  const observations: Observation[] = [];
  const first = (selector: string) => selectOne(selector, nodes);
  const attr = (selector: string, key: string) => {
    const element = first(selector);
    return element && 'attribs' in element ? element.attribs[key]?.trim() || null : null;
  };
  const titleNode = first('title');
  const title = (titleNode && textContent(titleNode).trim()) || null;
  const metaDescription = attr('meta[name="description"]', 'content');
  const h1Count = selectAll('h1', nodes).length;
  const lang = attr('html', 'lang');
  const canonical = attr('link[rel="canonical"]', 'href');
  const robotsMeta = attr('meta[name="robots"]', 'content');

  if (statusCode >= 400) {
    return { title, metaDescription, h1Count, lang, canonical, robotsMeta, observations };
  }

  if (!title) {
    observations.push({
      ruleId: 'seo-missing-title',
      category: 'seo',
      severity: 'high',
      confidence: 'confirmed',
      title: 'Missing <title> element',
      description: 'Indexable HTML page has no non-empty <title> tag.',
      actual: 'No <title> text',
      expected: 'Descriptive <title> element',
      expectationSource: 'HTML SEO baseline rule T-02',
      url: pageUrl,
      selector: 'head > title',
      profileId: null,
      reproducibleSteps: [`Fetch ${pageUrl} and inspect <head><title>`],
      evidenceIds: [],
      fingerprintParts: [pageUrl, 'seo-missing-title'],
      remediation: 'Add a unique, descriptive <title> element to the document <head>.',
      toolReference: 'html-seo@1.0.0',
      limitations: null,
    });
  }

  if (!metaDescription) {
    observations.push({
      ruleId: 'seo-missing-meta-description',
      category: 'seo',
      severity: 'medium',
      confidence: 'confirmed',
      title: 'Missing meta description',
      description: 'Page is missing <meta name="description">.',
      actual: 'No meta description attribute',
      expected: 'Non-empty <meta name="description" content="...">',
      expectationSource: 'HTML SEO baseline rule T-02',
      url: pageUrl,
      selector: 'head > meta[name="description"]',
      profileId: null,
      reproducibleSteps: [`Fetch ${pageUrl} and inspect <meta name="description">`],
      evidenceIds: [],
      fingerprintParts: [pageUrl, 'seo-missing-meta-description'],
      remediation: 'Add a concise <meta name="description"> summarizing the page.',
      toolReference: 'html-seo@1.0.0',
      limitations: null,
    });
  }

  if (h1Count === 0) {
    observations.push({
      ruleId: 'seo-missing-h1',
      category: 'seo',
      severity: 'medium',
      confidence: 'confirmed',
      title: 'Missing <h1> heading',
      description: 'Page does not contain a primary <h1> heading.',
      actual: '0 <h1> elements',
      expected: 'At least one descriptive <h1> heading',
      expectationSource: 'HTML SEO baseline rule T-02',
      url: pageUrl,
      selector: 'h1',
      profileId: null,
      reproducibleSteps: [`Inspect DOM of ${pageUrl} for <h1>`],
      evidenceIds: [],
      fingerprintParts: [pageUrl, 'seo-missing-h1'],
      remediation: 'Include a clear <h1> heading for the main page topic.',
      toolReference: 'html-seo@1.0.0',
      limitations: null,
    });
  } else if (h1Count > 1) {
    observations.push({
      ruleId: 'seo-multiple-h1',
      category: 'seo',
      severity: 'low',
      confidence: 'heuristic',
      title: `Multiple <h1> headings (${h1Count})`,
      description: 'Page contains more than one <h1> element.',
      actual: `${h1Count} <h1> elements`,
      expected: 'Single primary <h1> heading',
      expectationSource: 'HTML SEO advisory rule T-02',
      url: pageUrl,
      selector: 'h1',
      profileId: null,
      reproducibleSteps: [`Inspect DOM of ${pageUrl} for multiple <h1> tags`],
      evidenceIds: [],
      fingerprintParts: [pageUrl, 'seo-multiple-h1'],
      remediation: 'Use a single <h1> for the primary title and <h2>-<h6> for subsections.',
      toolReference: 'html-seo@1.0.0',
      limitations: 'Multiple <h1> elements can be valid in some HTML5 contexts; advisory.',
    });
  }

  if (!lang) {
    observations.push({
      ruleId: 'seo-missing-lang',
      category: 'seo',
      severity: 'medium',
      confidence: 'confirmed',
      title: 'Missing <html lang> attribute',
      description: 'The root <html> element does not specify a lang attribute.',
      actual: 'No lang attribute on <html>',
      expected: 'Valid BCP-47 lang attribute (e.g. lang="en")',
      expectationSource: 'HTML SEO & Accessibility baseline T-02',
      url: pageUrl,
      selector: 'html',
      profileId: null,
      reproducibleSteps: [`Inspect <html lang> on ${pageUrl}`],
      evidenceIds: [],
      fingerprintParts: [pageUrl, 'seo-missing-lang'],
      remediation: 'Add lang="en" (or appropriate language code) to the <html> tag.',
      toolReference: 'html-seo@1.0.0',
      limitations: null,
    });
  }

  // Validate JSON-LD if present
  selectAll('script[type="application/ld+json"]', nodes).forEach((el, idx) => {
    const raw = textContent(el).trim();
    if (!raw) return;
    try {
      JSON.parse(raw);
    } catch {
      observations.push({
        ruleId: 'seo-invalid-jsonld',
        category: 'seo',
        severity: 'medium',
        confidence: 'confirmed',
        title: 'Invalid JSON-LD structured data',
        description: `JSON-LD script #${idx + 1} failed JSON.parse().`,
        actual: 'Malformed JSON-LD',
        expected: 'Valid JSON-LD object',
        expectationSource: 'Structured data syntax T-02',
        url: pageUrl,
        selector: `script[type="application/ld+json"]:nth-of-type(${idx + 1})`,
        profileId: null,
        reproducibleSteps: [`Inspect JSON-LD script on ${pageUrl}`],
        evidenceIds: [],
        fingerprintParts: [pageUrl, 'seo-invalid-jsonld', String(idx)],
        remediation: 'Fix JSON syntax in the application/ld+json script block.',
        toolReference: 'html-seo@1.0.0',
        limitations: 'Syntax check only; schema.org vocabulary semantics not validated.',
      });
    }
  });

  return { title, metaDescription, h1Count, lang, canonical, robotsMeta, observations };
}
