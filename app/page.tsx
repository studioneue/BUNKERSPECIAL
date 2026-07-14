import { InfiniteGridRoom } from "@/components/InfiniteGridRoom";
import { sanityClient } from "@/lib/sanity/client";
import { wallImagesQuery } from "@/lib/sanity/queries";

export const revalidate = 30;

export default async function HomePage() {
  const wallImages = await sanityClient.fetch<string[]>(wallImagesQuery);

  return <InfiniteGridRoom imageUrls={wallImages} />;
}
