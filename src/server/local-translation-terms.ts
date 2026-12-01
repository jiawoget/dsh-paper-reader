import { createHash } from 'node:crypto';
import { glossaryTermPattern, parseGlossary, type GlossaryEntry } from '../shared/glossary.js';

export interface ProtectedTerm {
  start: number;
  end: number;
  target: string;
}

const LOCAL_CACHE_VERSION = 2;

const BUILTIN_GLOSSARY = new Map(
  Object.entries({
    'vector quantization': '向量量化',
    'deep residual learning': '深度残差学习',
    'residual learning': '残差学习',
    'residual network': '残差网络',
    'residual net': '残差网络',
    'residual function': '残差函数',
    'residual mapping': '残差映射',
    'residual vector': '残差向量',
    'residual representation': '残差表示',
    'shortcut connection': '捷径连接',
    'identity mapping': '恒等映射',
    backpropagation: '反向传播',
    'feedforward neural network': '前馈神经网络',
    'convolutional neural network': '卷积神经网络',
    'pseudorandom seed': '伪随机种子',
    'pseudo-random seed': '伪随机种子',
    pseudorandom: '伪随机',
    'pseudo-random': '伪随机',
    'random seed': '随机种子',
    'fixed seed': '固定种子',
    reproducibility: '可复现性',
    reproducible: '可复现',
    replication: '复现',
    simulation: '仿真',
    'ablation study': '消融实验',
    'ablation studies': '消融实验',
    ablation: '消融',
    throughput: '吞吐量',
    latency: '延迟',
    baseline: '基线',
    benchmark: '基准',
    hyperparameter: '超参数',
    tokenization: '分词',
    quantization: '量化',
    inference: '推理',
    'fine-tuning': '微调',
    overfitting: '过拟合'
  })
);

const VISION_TASKS = new Map(
  Object.entries({ detection: '检测', localization: '定位', segmentation: '分割' })
);

const TERM_VARIANTS = new Map<string, RegExp>([
  ['深度残差学习', /深[度层]?(?:剩余|残余|残留|留级|留{2,3}|残差)学习/g],
  ['残差学习', /(?:剩余|残余|残留|留级|留{2,3})学习/g],
  ['残差网络', /(?:剩余|残余|残留)(?:神经)?(?:网络|网)/g],
  ['残差函数', /(?:剩余|残余|残留|留守)(?:功能|函数)/g],
  ['残差映射', /(?:剩余|残余|残留)(?:绘图|映射)/g],
  ['残差向量', /(?:剩余|残余|残留)(?:向量|矢量)/g],
  ['残差表示', /(?:剩余|残余|残留)(?:表示|表征)/g],
  ['伪随机种子', /假冒(?:随机)?种子/g],
  ['伪随机', /假冒(?:随机)?/g],
  ['可复现性', /可复制性/g],
  ['可复现', /可复制/g],
  ['复现', /复制复制/g]
]);

const HEADINGS = new Map(
  Object.entries({
    abstract: '摘要',
    introduction: '引言',
    'related work': '相关工作',
    background: '背景',
    preliminaries: '预备知识',
    method: '方法',
    methods: '方法',
    methodology: '方法论',
    experiment: '实验',
    experiments: '实验',
    evaluation: '评估',
    results: '结果',
    discussion: '讨论',
    limitations: '局限性',
    'future work': '未来工作',
    conclusion: '结论',
    conclusions: '结论',
    replication: '复现',
    reproducibility: '可复现性',
    ablation: '消融实验',
    'ablation study': '消融实验',
    acknowledgments: '致谢',
    acknowledgements: '致谢',
    appendix: '附录',
    appendices: '附录',
    references: '参考文献'
  })
);

const URL_LITERAL_RE = new RegExp(
  [
    /https?:\/\/[^\s<>"{}]+(?<![.,;:!?])/,
    /(?:\{[\w.,+\s-]+\}|[\w.+-]+)@(?:[\w-]+\.)+[\w-]+/,
    /\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?(?:\s*\[[\w.-]+\])?/
  ]
    .map(re => re.source)
    .join('|'),
  'gi'
);

const OTHER_LITERAL_PATTERNS = [
  /\b[A-Za-z]\([A-Za-z]\w*\)(?:\s*(?::=|[=+\-−×÷])\s*(?:[A-Za-z]\([A-Za-z]\w*\)|[A-Za-z0-9]\b))*/,
  /\[\d+(?:[,\s–-]+\d+)*\]/,
  /\b\d+(?:\.\d+)?\s*%|\b\d+\.\d+\b/
];

const BUILTIN_KEYS = [...BUILTIN_GLOSSARY.keys()]
  .sort((a, b) => b.length - a.length)
  .map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

const CANDIDATE_RE = new RegExp(
  '(?<literal>' +
    OTHER_LITERAL_PATTERNS.map(re => re.source).join('|') +
    ')|\\b(?<term>(?:non-)?(?:' +
    BUILTIN_KEYS.join('|') +
    ')s?)\\b|\\b(?<word>[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*)\\b',
  'gi'
);

function overlaps(terms: readonly ProtectedTerm[], start: number, end: number): boolean {
  return terms.some(term => start < term.end && end > term.start);
}

export function localTranslationCacheScope(rawGlossary?: string): string {
  const entries = parseGlossary(rawGlossary);
  if (!entries.length) {
    return `local-v${LOCAL_CACHE_VERSION}`;
  }
  const canonical = entries
    .map(entry => `${entry.term.normalize('NFKC').toLowerCase()}=${entry.translation ?? ''}`)
    .sort()
    .join('\n');
  return `local-v${LOCAL_CACHE_VERSION}-${createHash('sha256').update(canonical).digest('hex').slice(0, 12)}`;
}

export function resolveHeading(
  source: string,
  userGlossary: readonly GlossaryEntry[] = []
): string | undefined {
  const heading = /^(\d+(?:\.\d+)*\.?\s+)?([a-z ]+)$/i.exec(source.trim());
  if (!heading) {
    return undefined;
  }
  const key = heading[2].trim().toLowerCase().replace(/\s+/g, ' ');
  const user = userGlossary.find(
    entry => entry.term.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') === key
  );
  if (user) {
    return (heading[1] ?? '') + (user.translation || user.term);
  }
  const title = HEADINGS.get(key);
  return title ? (heading[1] ?? '') + title : undefined;
}

export function protectedTerms(
  source: string,
  userGlossary: readonly GlossaryEntry[] = []
): ProtectedTerm[] {
  const terms: ProtectedTerm[] = [];
  for (const match of source.matchAll(URL_LITERAL_RE)) {
    const start = match.index;
    const end = start + match[0].length;
    if (!overlaps(terms, start, end)) {
      terms.push({ start, end, target: match[0] });
    }
  }
  if (userGlossary.length) {
    const sorted = [...userGlossary].sort((a, b) => b.term.length - a.term.length);
    for (const entry of sorted) {
      const raw = entry.term.trim();
      if (!raw) {
        continue;
      }
      const norm = raw.normalize('NFKC');
      const pattern =
        norm !== raw
          ? `${glossaryTermPattern(raw)}|${glossaryTermPattern(norm)}`
          : glossaryTermPattern(raw);
      const target = entry.translation || raw;
      for (const match of source.matchAll(new RegExp(pattern, 'giu'))) {
        const start = match.index;
        const end = start + match[0].length;
        if (!overlaps(terms, start, end)) {
          terms.push({ start, end, target });
        }
      }
    }
  }
  for (const match of source.matchAll(CANDIDATE_RE)) {
    const word = match[0];
    const start = match.index;
    let end = start + word.length;
    let target: string;
    if (match.groups?.term) {
      const lower = word.toLowerCase();
      const stripped = lower.replace(/^non-/, '');
      const base =
        BUILTIN_GLOSSARY.get(stripped) ?? BUILTIN_GLOSSARY.get(stripped.replace(/s$/, ''));
      if (!base) {
        continue;
      }
      target = (lower.startsWith('non-') ? '非' : '') + base;
    } else if (match.groups?.literal) {
      target = word;
    } else if (/[a-z][A-Z]|^[A-Z]{2}/.test(word)) {
      const task = /^\s+(detection|localization|segmentation)\b/i.exec(source.slice(end));
      target = word;
      if (task && !overlaps(terms, end, end + task[0].length)) {
        target += VISION_TASKS.get(task[1].toLowerCase())!;
        end += task[0].length;
      }
    } else {
      continue;
    }
    if (!overlaps(terms, start, end)) {
      terms.push({ start, end, target });
    }
  }
  return terms.sort((a, b) => a.start - b.start);
}

export function normalizeModelTerms(target: string, terms: readonly ProtectedTerm[]): string {
  let out = target;
  for (const term of terms) {
    const variant = TERM_VARIANTS.get(term.target);
    if (variant) {
      out = out.replace(variant, term.target);
    }
  }
  return out;
}
