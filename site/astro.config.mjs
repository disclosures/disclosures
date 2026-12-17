import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  site: 'https://disclosures.github.io',
  base: '/disclosures/docs',
  integrations: [
    starlight({
      title: 'Disclosures',
      description: 'Open-source tools for progressive disclosure in interfaces, workspaces and writing.',
      customCss: ['./src/brand.css'],
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/disclosures/disclosures' },
      ],
      sidebar: [
        {
          label: 'Start Here',
          autogenerate: { directory: 'start-here' },
        },
        {
          label: 'Guides',
          autogenerate: { directory: 'guides' },
        },
        {
          label: 'Patterns',
          autogenerate: { directory: 'patterns' },
        },
        {
          label: 'Reference',
          autogenerate: { directory: 'reference' },
        },
        {
          label: 'Explanations',
          autogenerate: { directory: 'explanations' },
        },
      ],
    }),
  ],
});
