import { defineField, defineType } from "sanity";

export const wallImageType = defineType({
  name: "wallImage",
  title: "Wall Image",
  type: "document",
  fields: [
    defineField({
      name: "image",
      title: "Image",
      type: "image",
      options: {
        hotspot: true,
      },
      validation: (rule) => rule.required(),
    }),
  ],
  preview: {
    select: {
      media: "image",
    },
    prepare({ media }) {
      return {
        title: "Wall image",
        media,
      };
    },
  },
});
