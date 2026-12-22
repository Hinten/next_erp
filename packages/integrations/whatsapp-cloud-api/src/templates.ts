import { z } from 'zod';

const button = z.object({
  type: z.string(),
  text: z.string().min(1),
  url: z.string().optional(),
  phone_number: z.string().optional(),
});
const component = z.object({
  type: z.string(),
  format: z.string().optional(),
  text: z.string().optional(),
  buttons: z.array(button).optional(),
});
const template = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  language: z.string().min(1),
  status: z.string(),
  components: z.array(component),
});

export const templatePage = z.object({
  data: z.array(z.unknown()),
  paging: z
    .object({
      next: z.string().min(1).optional(),
      cursors: z.object({ after: z.string().min(1).optional() }).optional(),
    })
    .optional(),
});

export interface StaticTemplate {
  id: string;
  name: string;
  language: string;
  content: string;
}

/** Allow only components that can be sent with name + language alone. */
export function staticTemplate(raw: unknown): StaticTemplate | null {
  const parsed = template.safeParse(raw);
  if (!parsed.success || parsed.data.status !== 'APPROVED') return null;
  const { id, name, language, components } = parsed.data;
  const parts = new Map<string, string>();
  for (const item of components) {
    if (parts.has(item.type)) return null;
    if (item.type === 'BUTTONS') {
      if (!item.buttons?.length) return null;
      const labels: string[] = [];
      for (const b of item.buttons) {
        if (b.type === 'QUICK_REPLY') labels.push(b.text);
        else if (b.type === 'URL' && b.url) labels.push(`${b.text} (${b.url})`);
        else if (b.type === 'PHONE_NUMBER' && b.phone_number)
          labels.push(`${b.text} (${b.phone_number})`);
        else return null;
      }
      parts.set(item.type, labels.join('\n'));
    } else {
      if (
        !['HEADER', 'BODY', 'FOOTER'].includes(item.type) ||
        (item.format && item.format !== 'TEXT') ||
        !item.text?.trim()
      )
        return null;
      parts.set(item.type, item.text);
    }
  }
  if (!parts.has('BODY')) return null;
  const content = ['HEADER', 'BODY', 'FOOTER', 'BUTTONS']
    .map((k) => parts.get(k))
    .filter(Boolean)
    .join('\n\n');
  if (content.includes('{{') || content.includes('}}')) return null;
  return { id, name, language, content };
}
