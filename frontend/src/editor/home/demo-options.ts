import { t } from '../i18n';

export const DEMO_ARTIST = 'Kotoha';

export function demoTitle(): string {
  return t('home.demo.title');
}

export const DEMO_KINDS = ['classic', 'neon', 'credits'] as const;
export type DemoKind = (typeof DEMO_KINDS)[number];

export function demoOptions() {
  return [
    { value: 'classic' as const, label: t('home.demo.classic.label'), description: t('home.demo.classic.desc') },
    { value: 'neon' as const, label: t('home.demo.neon.label'), description: t('home.demo.neon.desc') },
    { value: 'credits' as const, label: t('home.demo.credits.label'), description: t('home.demo.credits.desc') },
  ] as const;
}

export const DEMOS = demoOptions();
