type Text = { type: 'string'; description: string; minLength?: number; maxLength: number; enum?: readonly string[] };
type Flag = { type: 'boolean'; description: string };
type Whole = { type: 'integer'; description: string; minimum: number; maximum: number };
type Choices = { type: 'array'; description: string; items: { type: 'string'; enum: readonly string[] }; maxItems: number };
export type Property = Text | Flag | Whole | Choices;

/** The part of JSON Schema that the tools need. */
export type InputSchema = {
  type: 'object';
  properties: Record<string, Property>;
  required?: string[];
  additionalProperties: false;
};

function valueProblem(property: Property, value: unknown): string | null {
  switch (property.type) {
    case 'string': {
      if (typeof value !== 'string') return 'must be a text';
      const { minLength = 0, maxLength } = property;
      if (value.length < minLength) return 'must not be empty';
      if (value.length > maxLength) return `can have at most ${maxLength} characters`;
      return property.enum && !property.enum.includes(value) ? `must be one of: ${property.enum.join(', ')}` : null;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'integer':
      return Number.isSafeInteger(value) && (value as number) >= property.minimum && (value as number) <= property.maximum
        ? null : `must be a whole number from ${property.minimum} to ${property.maximum}`;
    case 'array':
      return Array.isArray(value) && value.length <= property.maxItems && value.every((item) => property.items.enum.includes(item))
        ? null : `must be a list of up to ${property.maxItems} of: ${property.items.enum.join(', ')}`;
  }
}

/** What is wrong with the arguments, in words that help an assistant to correct them, or null. */
export function argumentProblem({ properties, required = [] }: InputSchema, input: Record<string, unknown>): string | null {
  const missing = required.find((name) => input[name] === undefined);
  if (missing) return `"${missing}" is missing`;
  for (const [name, value] of Object.entries(input)) {
    if (!Object.hasOwn(properties, name)) return `There is no argument "${name}"`;
    const problem = valueProblem(properties[name]!, value);
    if (problem) return `"${name}" ${problem}`;
  }
  return null;
}
