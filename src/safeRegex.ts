const nestedQuantifier = /\([^)]*[+*][^)]*\)[+*{]/;
const repeatedGroup = /\([^)]+\)\{\d+,/;

/** Compile a model-supplied search pattern with basic ReDoS guards. */
export function compileSafeSearchRegex(query: string): RegExp {
  if (!query) throw new Error('search_code requires a non-empty query.');
  if (query.length > 200) throw new Error('search_code regex queries must be 200 characters or fewer.');
  if (nestedQuantifier.test(query) || repeatedGroup.test(query) || /(\+|\*){2,}/.test(query)) {
    throw new Error('search_code rejected a potentially catastrophic regular expression.');
  }
  try {
    return new RegExp(query, 'i');
  } catch {
    throw new Error('search_code received an invalid regular expression.');
  }
}
