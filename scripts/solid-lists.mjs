import solid from "eslint-plugin-solid";

const preferFor = solid.rules["prefer-for"];

export default {
  meta: { name: "ren" },
  rules: {
    "jsx-lists": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return preferFor.create({
          options: context.options,
          settings: context.settings,
          report({ node }) {
            context.report({
              node,
              message:
                "Use <Keyed> for daemon rows, <For> for stable identities or <For keyed={false}> for stable positions.",
            });
          },
        });
      },
    },
  },
};
