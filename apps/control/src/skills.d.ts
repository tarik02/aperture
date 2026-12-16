/** A skill of `skills/`, built in: each file's path in its directory, and its text. */
declare module "skill:*" {
  const files: { readonly "SKILL.md": string } & Readonly<Record<string, string>>;
  export default files;
}
