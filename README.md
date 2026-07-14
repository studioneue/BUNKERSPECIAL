# Next.js + Sanity Infinite Grid Room

This project includes:

- Next.js (App Router, TypeScript) frontend at `/`
- Embedded Sanity Studio at `/studio`
- Sanity project already wired to:
  - `projectId`: `ni4wz1w0`
  - `dataset`: `production`
- Netlify-ready configuration with `@netlify/plugin-nextjs`

## Local development

1. Install dependencies:

```bash
npm install
```

2. Start the app:

```bash
npm run dev
```

3. Open:

- Frontend: [http://localhost:3000](http://localhost:3000)
- Sanity Studio: [http://localhost:3000/studio](http://localhost:3000/studio)

No separate Studio process is needed. Studio is embedded inside Next.js.

## Sanity content model

Two document types are available:

- `post` with fields:
  - `title`
  - `slug`
  - `body`
- `wallImage` with a single field:
  - `image`

Create and publish `wallImage` documents in Studio to populate the immersive room walls with your uploaded images.

## Environment variables

Defaults are already configured in code and `netlify.toml`:

- `NEXT_PUBLIC_SANITY_PROJECT_ID=ni4wz1w0`
- `NEXT_PUBLIC_SANITY_DATASET=production`
- `NEXT_PUBLIC_SANITY_API_VERSION=2025-01-01`

You can override them in `.env.local` if needed.

## Deploy to Netlify

1. Push this project to a Git provider (GitHub/GitLab/Bitbucket).
2. Create a new site on Netlify from the repository.
3. Netlify will read `netlify.toml` automatically:
   - Build command: `npm run build`
   - Next.js runtime plugin: `@netlify/plugin-nextjs`
4. Verify routes after deploy:
   - `/` for the frontend
   - `/studio` for embedded Sanity Studio

## Notes

- There are no redirects from `/` to `/studio`.
- The homepage is a pure immersive canvas experience (no extra text/UI).
