export const wallImagesQuery = `
  *[_type == "wallImage"] | order(_createdAt desc)[0...120]{
    "url": image.asset->url
  }.url
`;
