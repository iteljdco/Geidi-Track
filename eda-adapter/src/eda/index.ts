// EDA-side surface: the adapter port, its Taiga binding, the instance resolver,
// and the feature-flagged selector. In the EDA monorepo this layer lives in EDA
// and imports the Taiga adapter as `@geidi/eda-taiga-adapter`.
export * from "./event.ts";
export * from "./port.ts";
export * from "./resolver.ts";
export * from "./taiga-binding.ts";
export * from "./bindings.ts";
export * from "./registry-resolver.ts";
