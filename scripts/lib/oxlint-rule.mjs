export function rule(create, schema = []) {
  return { meta: Object.freeze({ type: "problem", schema }), create };
}

export function ownedRule(create) {
  return rule(
    (context) => {
      if (context.options[0] !== "owner")
        return create((node, message) => context.report({ node, message }), context);
      let found = false;
      const visitors = create(() => {
        found = true;
      }, context);
      return {
        ...visitors,
        "Program:exit"(node) {
          visitors["Program:exit"]?.(node);
          if (!found)
            context.report({
              node,
              message:
                "Restore the centralized implementation or remove this stale owner override.",
            });
        },
      };
    },
    [{ enum: ["owner"] }],
  );
}
