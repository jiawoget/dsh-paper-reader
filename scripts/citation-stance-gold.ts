import type { CitationSection, CitationStance } from '../src/shared/citation-stance-types.js';

export interface GoldCitationCase {
  id: string;
  domain: 'cs' | 'med';
  targetTitle: string;
  citingTitle: string;
  section: CitationSection;
  context: string;
  expected: CitationStance;
}

export const CITATION_STANCE_GOLD: readonly GoldCitationCase[] = [
  {
    id: 'cs-sup-1',
    domain: 'cs',
    targetTitle: 'Efficient Memory Management for Large Language Model Serving with PagedAttention',
    citingTitle: 'Reproducing Paged KV-Cache Gains at Scale',
    section: 'Results',
    expected: 'supporting',
    context:
      'Our independent benchmark on 70B models confirms Kwon et al. (2023): replacing contiguous KV buffers with PagedAttention reduced memory waste below 4% and reproduced their 2.3x throughput gain.'
  },
  {
    id: 'cs-sup-2',
    domain: 'cs',
    targetTitle: 'FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness',
    citingTitle: 'Empirical Audit of IO-Aware Kernels on Hopper GPUs',
    section: 'Results',
    expected: 'supporting',
    context:
      'Consistent with Dao et al. (2022), HBM-to-SRAM tiling in FlashAttention eliminated the memory-bandwidth bottleneck and matched exact attention outputs within 1e-4 across 32k context lengths.'
  },
  {
    id: 'cs-ext-1',
    domain: 'cs',
    targetTitle: 'Efficient Memory Management for Large Language Model Serving with PagedAttention',
    citingTitle: 'vAttention: Dynamic Virtual Memory for LLM Serving',
    section: 'Methods',
    expected: 'extending',
    context:
      'Building directly on PagedAttention (Kwon et al., 2023), we extend its block-level KV management by delegating page mapping to CUDA virtual memory APIs so standard kernels run without custom block-table indexing.'
  },
  {
    id: 'cs-ext-2',
    domain: 'cs',
    targetTitle: 'LoRA: Low-Rank Adaptation of Large Language Models',
    citingTitle: 'QLoRA: Efficient Finetuning of Quantized LLMs',
    section: 'Methods',
    expected: 'extending',
    context:
      'We adapt LoRA (Hu et al., 2021) to 4-bit NormalFloat quantized base weights and add paged optimizers, extending low-rank adapters to fine-tune 65B models on a single 48GB GPU.'
  },
  {
    id: 'cs-con-1',
    domain: 'cs',
    targetTitle: 'Efficient Memory Management for Large Language Model Serving with PagedAttention',
    citingTitle: 'Limits of Fixed-Size KV Blocks in Prefix Sharing',
    section: 'Discussion',
    expected: 'contrasting',
    context:
      'However, contrary to the assumption in Kwon et al. (2023), fixed-size PagedAttention blocks suffer severe fragmentation and high metadata lookup overhead when serving short, heterogeneous agentic prompts.'
  },
  {
    id: 'cs-con-2',
    domain: 'cs',
    targetTitle: 'FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness',
    citingTitle: 'Why Tiled Decoding Stalls on Small Batches',
    section: 'Results',
    expected: 'contrasting',
    context:
      'While FlashAttention (Dao et al., 2022) accelerates prefill, its tiling schedule underutilizes GPU streaming multiprocessors during single-query decoding, yielding 1.6x slower latency than FlashDecoding.'
  },
  {
    id: 'cs-men-1',
    domain: 'cs',
    targetTitle: 'Attention Is All You Need',
    citingTitle: 'A Survey of Distributed Transformer Serving',
    section: 'Introduction',
    expected: 'mentioning',
    context:
      'Modern large language models follow the Transformer architecture introduced by Vaswani et al. (2017), which relies on stacked multi-head self-attention layers.'
  },
  {
    id: 'cs-men-2',
    domain: 'cs',
    targetTitle: 'Efficient Memory Management for Large Language Model Serving with PagedAttention',
    citingTitle: 'Taxonomy of LLM Inference Engines',
    section: 'Introduction',
    expected: 'mentioning',
    context:
      'Recent production serving frameworks include TensorRT-LLM, TGI, and vLLM powered by PagedAttention (Kwon et al., 2023).'
  },
  {
    id: 'med-sup-1',
    domain: 'med',
    targetTitle: 'Once-Weekly Semaglutide in Adults with Overweight or Obesity',
    citingTitle: 'Real-World Effectiveness of Semaglutide 2.4 mg in Obesity Clinics',
    section: 'Results',
    expected: 'supporting',
    context:
      'Our multicenter cohort corroborates the STEP 1 trial (Wilding et al., 2021), demonstrating a sustained 14.2% mean body-weight reduction at 68 weeks with comparable tolerability.'
  },
  {
    id: 'med-sup-2',
    domain: 'med',
    targetTitle: 'Semaglutide and Cardiovascular Outcomes in Obesity without Diabetes',
    citingTitle: 'Meta-Analysis of GLP-1 Receptor Agonists in Secondary Prevention',
    section: 'Results',
    expected: 'supporting',
    context:
      'Pooled registry data validate the SELECT findings (Lincoff et al., 2023), confirming a statistically significant 19% relative reduction in major adverse cardiovascular events among nondiabetic adults.'
  },
  {
    id: 'med-ext-1',
    domain: 'med',
    targetTitle: 'Once-Weekly Semaglutide in Adults with Overweight or Obesity',
    citingTitle: 'STEP-UP Protocol: Combining Semaglutide with Resistance Training',
    section: 'Methods',
    expected: 'extending',
    context:
      'We adapted the 16-week dose-escalation regimen from Wilding et al. (2021) by integrating supervised resistance exercise and protein supplementation to preserve lean skeletal muscle mass.'
  },
  {
    id: 'med-ext-2',
    domain: 'med',
    targetTitle: 'Tirzepatide Once Weekly for the Treatment of Obesity',
    citingTitle: 'Dual Incretin Titration Optimization in East Asian Cohorts',
    section: 'Methods',
    expected: 'extending',
    context:
      'Extending the SURMOUNT-1 protocol (Jastreboff et al., 2022), we modified the maintenance titration schedule with an intermediate 7.5 mg stabilization phase for patients with lower baseline BMI.'
  },
  {
    id: 'med-con-1',
    domain: 'med',
    targetTitle: 'Once-Weekly Semaglutide in Adults with Overweight or Obesity',
    citingTitle: 'Weight Regain and Gastrointestinal Discontinuation After Semaglutide',
    section: 'Discussion',
    expected: 'contrasting',
    context:
      'In contrast to the favorable tolerability profile emphasized by Wilding et al. (2021), real-world pharmacovigilance revealed 34% discontinuation due to persistent nausea and rapid regain of two-thirds of lost weight upon withdrawal.'
  },
  {
    id: 'med-con-2',
    domain: 'med',
    targetTitle: 'Semaglutide and Cardiovascular Outcomes in Obesity without Diabetes',
    citingTitle: 'Lean Mass Loss and Biliary Risk in Older Adults on GLP-1 Agonists',
    section: 'Discussion',
    expected: 'contrasting',
    context:
      'Although Lincoff et al. (2023) reported net cardiovascular benefit, their trial did not evaluate sarcopenia, and our geriatric cohort observed elevated gallbladder events and clinically meaningful lean-mass depletion.'
  },
  {
    id: 'med-men-1',
    domain: 'med',
    targetTitle: 'Once-Weekly Semaglutide in Adults with Overweight or Obesity',
    citingTitle: 'Clinical Practice Guidelines for Pharmacotherapy of Obesity',
    section: 'Introduction',
    expected: 'mentioning',
    context:
      'Once-weekly subcutaneous semaglutide 2.4 mg was evaluated for chronic weight management in adults without diabetes in the STEP 1 trial (Wilding et al., 2021).'
  },
  {
    id: 'med-men-2',
    domain: 'med',
    targetTitle: 'Tirzepatide Once Weekly for the Treatment of Obesity',
    citingTitle: 'Mechanisms of Incretin Receptor Co-Agonism',
    section: 'Introduction',
    expected: 'mentioning',
    context:
      'Currently approved anti-obesity incretin therapies include semaglutide and the dual GIP/GLP-1 agonist tirzepatide (Jastreboff et al., 2022).'
  }
];
