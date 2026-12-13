// Los nombres describen asientos estables; nunca se usan como identificadores.
export function normalizeSeatName(value) {
  return value.trim().replace(/\s+/g, ' ');
}

export function rosterProblem(names) {
  const empty = names.findIndex(name => !normalizeSeatName(name));
  if (empty !== -1) return `Falta el nombre del asiento ${empty + 1}.`;
  const seen = new Map();
  for (const [index, raw] of names.entries()) {
    const name = normalizeSeatName(raw);
    if (name.length > 40) return `El nombre del asiento ${index + 1} debe tener como máximo 40 caracteres.`;
    const key = name.normalize('NFC').toLocaleLowerCase('es');
    if (seen.has(key)) return `Los asientos ${seen.get(key)} y ${index + 1} tienen el mismo nombre. Añade una inicial o un apodo para distinguirlos.`;
    seen.set(key, index + 1);
  }
  return '';
}

export function validateRosterNames(names, count, { allowIncomplete = false } = {}) {
  if (!Array.isArray(names) || names.length !== count || names.some(name => typeof name !== 'string' || normalizeSeatName(name).length > 40)) {
    throw Error('La lista de nombres no coincide con los asientos o contiene un nombre no válido.');
  }
  const normalized = names.map(normalizeSeatName);
  if (!allowIncomplete) {
    const problem = rosterProblem(normalized);
    if (problem) throw Error(problem);
  }
  return normalized;
}
