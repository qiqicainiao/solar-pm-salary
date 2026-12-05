import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

// F2-1: long-tail content schema (blueprint appendix B).
// Hard rule: file name = slug field = entry.id; no subdirectories under tools/.
const PREFILL_KEYS = new Set(['city', 'yoe_band', 'role']);

const toolSchema = ({ image }: any) =>
  z.object({
    title: z.string(),
    description: z.string().max(160),
    slug: z.string().regex(/^[a-z0-9-]+$/),
    category: z.enum(['calculator', 'guide', 'faq', 'comparison', 'template', 'checklist']),
    tags: z.array(z.string()).min(1).max(5),
    related: z.array(z.string()).max(5).default([]),
    jsonLdType: z.enum(['WebPage', 'FAQPage', 'CollectionPage', 'ItemPage', 'Article']),
    pageType: z.enum(['landing', 'guide', 'faq', 'blog', 'tool', 'comparison']),
    datePublished: z.date().optional(),
    dateModified: z.date().optional(),
    authorName: z.string().optional(),
    ogImage: image().optional(),
    themeColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    intentLevel: z.enum(['A', 'B', 'C']).default('C'),
    prefill: z
      .array(
        z.object({
          key: z.string().refine((key) => PREFILL_KEYS.has(key), {
            message: `prefill key must be one of: ${[...PREFILL_KEYS].join(', ')}`,
          }),
          value: z.string(),
        }),
      )
      .default([]),
    prefillPath: z.string().regex(/^\//).optional(),
    sources: z
      .array(
        z.object({
          label: z.string(),
          url: z.string().url(),
          scope: z.string(),
          updated: z.string(),
          version: z.string(),
        }),
      )
      .default([]),
    noindex: z.boolean().default(false),
  });

// V2 /toolbox/: same long-tail fields plus the frozen scene-tool contract.
const toolboxSchema = ({ image }: any) =>
  toolSchema({ image }).extend({
    toolId: z.string().regex(/^[a-z0-9-]+$/),
    sceneStep: z.enum(['diagnose', 'calculate', 'compare', 'decide', 'deliver', 'revisit']),
    nextTool: z.string().nullable().default(null),
    keywordEvidence: z.string().min(3),
  });

const faqSchema = ({ image }: any) =>
  z.object({
    title: z.string(),
    description: z.string().max(160),
    slug: z.string().regex(/^[a-z0-9-]+$/),
    category: z.enum(['roles', 'salary', 'career', 'location', 'tool']),
    tags: z.array(z.string()).min(1).max(5),
    related: z.array(z.string()).max(5).default([]),
    questions: z
      .array(
        z.object({
          q: z.string().min(8),
          a: z.string().min(60),
        }),
      )
      .min(3)
      .max(8),
    datePublished: z.date().optional(),
    dateModified: z.date().optional(),
    authorName: z.string().optional(),
    ogImage: image().optional(),
    themeColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    prefill: z
      .array(
        z.object({
          key: z.string().refine((key) => PREFILL_KEYS.has(key), {
            message: `prefill key must be one of: ${[...PREFILL_KEYS].join(', ')}`,
          }),
          value: z.string(),
        }),
      )
      .default([]),
    prefillPath: z.string().regex(/^\//).optional(),
    sources: z
      .array(
        z.object({
          label: z.string(),
          url: z.string().url(),
          scope: z.string(),
          updated: z.string(),
          version: z.string(),
        }),
      )
      .default([]),
    noindex: z.boolean().default(false),
  });

export const collections = {
  tools: defineCollection({
    loader: glob({ pattern: '**/*.md', base: './src/content/tools' }),
    schema: toolSchema,
  }),
  faq: defineCollection({
    loader: glob({ pattern: '**/*.md', base: './src/content/faq' }),
    schema: faqSchema,
  }),
  toolbox: defineCollection({
    loader: glob({ pattern: '**/*.md', base: './src/content/toolbox' }),
    schema: toolboxSchema,
  }),
};
