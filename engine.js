/**
 * LOBOS: motor puro, determinista y serializable. Las decisiones siempre las
 * introduce una persona. Los campos privados nunca deben leerse en voz alta.
 *
 * applyAction(game, { targets: [seat] }) para select; {} para continue;
 * { heal: boolean, poison: seat|null } para witch;
 * { votes: { [voterSeat]: targetSeat } } para vote (todos los vivos).
 * El resultado es un estado nuevo; guardar el anterior permite deshacer.
 */

const NAMES = Object.freeze({
  villager: 'Aldeano', wolf: 'Hombre lobo', seer: 'Vidente', witch: 'Bruja',
  hunter: 'Cazador', cupid: 'Cupido', guard: 'Protector', bear: 'Domador de osos',
  whitewolf: 'Lobo albino',
});
const WOLVES = new Set(['wolf', 'whitewolf']);
const NIGHT_STEPS = new Set(['night-start', 'cupid', 'lover-notify', 'lovers', 'guard', 'seer', 'seer-result', 'wolves', 'whitewolf', 'witch']);
const DAY_STEPS = new Set(['mayor-election', 'dawn', 'hunter', 'death-announcement', 'mayor-successor', 'bear', 'discussion', 'vote', 'revote', 'tie-break', 'vote-result']);
const PLANNED_STEPS = new Set(['cupid', 'lover-notify', 'lovers', 'guard', 'seer', 'wolves', 'whitewolf', 'witch']);
const clone = (value) => JSON.parse(JSON.stringify(value));
const alive = (state) => state.players.filter((p) => p.alive);
const seats = (players) => players.map((p) => p.seat);
const get = (state, seat) => state.players.find((p) => p.seat === seat);
const actors = (state, role) => seats(alive(state).filter((p) => p.role === role));
const wolf = (player) => WOLVES.has(player.role);
// El asiento conserva la identidad y el orden circular; el nombre solo etiqueta.
const reference = (state, seat, fallback = `n.º ${seat}`) => get(state, seat)?.name ? `${get(state, seat).name} (n.º ${seat})` : fallback;
export const playerLabel = (state, seat) => reference(state, seat);
const list = (state, numbers) => numbers.map((n) => playerLabel(state, n)).join(', ');
const toPlayer = (state, seat) => get(state, seat)?.name ? `a ${playerLabel(state, seat)}` : `al asiento ${seat}`;
const ofPlayer = (state, seat) => get(state, seat)?.name ? `de ${playerLabel(state, seat)}` : `del asiento ${seat}`;
const assert = (condition, message) => { if (!condition) throw new Error(message); };

// Todo el historial es privado. Publicar solo currentStep.publicText.
function recordDecision(state, step, text, details = {}) {
  const when = state.phase === 'night' ? `Noche ${state.night}` : state.day ? `Día ${state.day}` : 'Preparación';
  state.log.push({ type: 'decision', step, phase: state.phase, night: state.night, day: state.day, text: `${when} · ${text}`, ...clone(details) });
}

/** Validación de copias importadas y almacenamiento; no modifica el estado. */
export function validateGame(state) {
  const valid = (condition, message) => assert(condition, `Partida no válida: ${message}`);
  const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  valid(record(state) && state.version === 1, 'formato o versión incompatible.');
  valid(Array.isArray(state.players) && state.players.length >= 8 && state.players.length <= 24, 'faltan los 8–24 asientos.');
  const count = state.players.length;
  const seat = (value) => integer(value, 1, count);
  const optionalSeat = (value) => value === null || seat(value);
  const seatList = (value) => Array.isArray(value) && value.length <= count && value.every(seat) && new Set(value).size === value.length;
  valid(state.players.every((p, i) => record(p) && p.seat === i + 1 && typeof p.alive === 'boolean' && typeof p.role === 'string' && Object.hasOwn(NAMES, p.role)), 'los asientos, cartas o estados de vida son incorrectos.');
  valid(state.players.every((p) => !Object.hasOwn(p, 'name') || (typeof p.name === 'string' && p.name.length >= 1 && p.name.length <= 40 && p.name === p.name.trim())), 'los nombres deben tener entre 1 y 40 caracteres, sin espacios al principio ni al final.');
  const cards = state.players.map((p) => p.role);
  valid(cards.some((role) => WOLVES.has(role)) && cards.some((role) => !WOLVES.has(role)), 'el reparto original necesita lobos y aldea.');
  for (const role of Object.keys(NAMES)) {
    if (!['wolf', 'villager'].includes(role)) valid(cards.filter((r) => r === role).length <= 1, `carta única repetida: ${NAMES[role]}.`);
  }
  valid(!cards.includes('whitewolf') || (cards.includes('wolf') && !cards.includes('cupid')), 'combinación del albino incompatible.');
  valid(integer(state.night, 1, 10000) && integer(state.day, 0, state.night), 'número de noche o día incorrecto.');
  valid(NIGHT_STEPS.has(state.step) || DAY_STEPS.has(state.step) || state.step === 'finished', 'paso desconocido.');
  const expectedPhase = NIGHT_STEPS.has(state.step) ? 'night' : DAY_STEPS.has(state.step) ? 'day' : 'finished';
  valid(state.phase === expectedPhase, 'el paso no coincide con la fase.');
  valid(typeof state.mayorEnabled === 'boolean' && optionalSeat(state.mayor), 'cargo de alguacil incorrecto.');
  valid(state.mayorEnabled || state.mayor === null, 'hay alguacil con el cargo desactivado.');
  valid(state.step !== 'mayor-election' || (state.mayorEnabled && state.mayor === null && state.day === 0 && state.night === 1), 'elección inicial de alguacil incorrecta.');
  valid(seatList(state.lovers) && [0, 2].includes(state.lovers.length), 'vínculo de enamorados incorrecto.');
  valid(!state.lovers.length || cards.includes('cupid'), 'hay enamorados sin Cupido.');
  valid(!state.lovers.length || get(state, state.lovers[0]).alive === get(state, state.lovers[1]).alive, 'el vínculo de enamorados quedó sin resolver.');
  valid(record(state.potions) && typeof state.potions.heal === 'boolean' && typeof state.potions.poison === 'boolean', 'faltan las pociones de la bruja o no son válidas.');
  valid(optionalSeat(state.previousProtection), 'protección anterior incorrecta.');
  valid(Array.isArray(state.nightPlan) && state.nightPlan.length <= 8 && state.nightPlan.every((id) => PLANNED_STEPS.has(id)) && new Set(state.nightPlan).size === state.nightPlan.length, 'secuencia nocturna incorrecta.');
  for (const [index, id] of state.nightPlan.entries()) {
    const role = ['lover-notify', 'lovers'].includes(id) ? 'cupid' : id;
    valid(role === 'wolves' ? cards.some((r) => WOLVES.has(r)) : cards.includes(role), 'la secuencia nocturna contiene un personaje ausente.');
    if (NIGHT_STEPS.has(state.step) && index >= state.nightIndex && role !== 'wolves') valid(actors(state, role).length === 1, 'la secuencia nocturna contiene un personaje eliminado.');
  }
  valid(integer(state.nightIndex, -1, state.nightPlan.length), 'posición nocturna incorrecta.');
  if (NIGHT_STEPS.has(state.step) && state.step !== 'night-start') {
    valid(state.nightPlan[state.nightIndex] === (state.step === 'seer-result' ? 'seer' : state.step), 'el turno nocturno activo no corresponde a la secuencia.');
  }
  valid(record(state.nightData), 'faltan las decisiones de la noche.');
  const emptyNight = Object.keys(state.nightData).length === 0;
  valid(!emptyNight || ['night-start', 'mayor-election'].includes(state.step), 'faltan decisiones necesarias para resolver la noche.');
  if (!emptyNight) {
    for (const key of ['protected', 'wolfVictim', 'whiteVictim', 'poison']) valid(optionalSeat(state.nightData[key]), `objetivo nocturno incorrecto: ${key}.`);
    valid(typeof state.nightData.healed === 'boolean', 'decisión de curación incorrecta.');
    valid(state.nightData.wolfVictim === null || !wolf(get(state, state.nightData.wolfVictim)), 'la víctima de la manada no puede ser lobo.');
    valid(state.nightData.whiteVictim === null || get(state, state.nightData.whiteVictim).role === 'wolf', 'la víctima del albino debe ser otro lobo.');
  }
  valid(state.reveal === null || (record(state.reveal) && seat(state.reveal.seat) && typeof state.reveal.role === 'string' && Object.hasOwn(NAMES, state.reveal.role) && get(state, state.reveal.seat).role === state.reveal.role), 'revelación de la vidente incorrecta.');
  valid(state.step === 'seer-result' ? state.reveal !== null : state.reveal === null, 'la respuesta de la vidente no corresponde al paso activo.');
  const effect = (value) => record(value) && ['hunter', 'mayor-successor'].includes(value.kind) && seat(value.seat) && !get(state, value.seat).alive && (value.kind !== 'hunter' || get(state, value.seat).role === 'hunter');
  valid(Array.isArray(state.pendingEffects) && state.pendingEffects.length <= count * 2 && state.pendingEffects.every(effect), 'efectos pendientes incorrectos.');
  valid(new Set(state.pendingEffects.map((item) => `${item.kind}:${item.seat}`)).size === state.pendingEffects.length, 'hay efectos pendientes duplicados.');
  valid(state.activeEffect === null || effect(state.activeEffect), 'efecto activo incorrecto.');
  if (['hunter', 'mayor-successor'].includes(state.step)) {
    valid(state.activeEffect?.kind === state.step && alive(state).length > 0, 'falta el personaje que debe resolver su último efecto.');
    if (state.step === 'mayor-successor') valid(state.mayor === state.activeEffect.seat, 'la sucesión no corresponde al alguacil actual.');
  }
  valid([null, 'day', 'night'].includes(state.resolutionAfter), 'continuación de la partida incorrecta.');
  if (['dawn', 'hunter', 'death-announcement', 'mayor-successor', 'vote-result'].includes(state.step)) valid(state.resolutionAfter !== null, 'falta la continuación tras resolver las muertes.');
  valid(seatList(state.lastDeaths) && state.lastDeaths.every((n) => !get(state, n).alive), 'lista de eliminados incorrecta.');
  valid(record(state.voteTally) && Object.keys(state.voteTally).length <= count && Object.entries(state.voteTally).every(([n, votes]) => String(Number(n)) === n && seat(Number(n)) && integer(votes, 0, count * 2)), 'recuento de votos incorrecto.');
  valid(seatList(state.tiedSeats) && [1, 2].includes(state.voteRound), 'datos de desempate incorrectos.');
  if (['revote', 'tie-break'].includes(state.step)) valid(state.tiedSeats.length >= 2 && state.tiedSeats.every((n) => get(state, n).alive), 'faltan candidatos vivos empatados.');
  if (state.step === 'tie-break') valid(state.mayor !== null && get(state, state.mayor).alive, 'el desempate necesita un alguacil vivo.');
  if (['cupid', 'seer', 'seer-result', 'guard', 'witch', 'whitewolf', 'bear'].includes(state.step)) {
    const role = state.step === 'seer-result' ? 'seer' : state.step;
    valid(actors(state, role).length === 1, `falta el personaje vivo de ${NAMES[role]}.`);
    if (['cupid', 'seer', 'seer-result'].includes(state.step)) valid(alive(state).length >= 2, 'no quedan suficientes personas para esta elección.');
  }
  if (state.step === 'wolves') valid(alive(state).some(wolf), 'no quedan lobos para actuar.');
  if (['lover-notify', 'lovers'].includes(state.step)) valid(state.lovers.length === 2 && state.lovers.every((n) => get(state, n).alive), 'falta la pareja viva que debe reconocerse.');
  valid(Array.isArray(state.log) && state.log.length <= 20000 && state.log.every((entry) => record(entry) && typeof entry.text === 'string' && entry.text.length <= 10000), 'historial incorrecto o demasiado grande.');
  valid(state.winner === null || (record(state.winner) && ['draw', 'village', 'wolves', 'whitewolf', 'lovers'].includes(state.winner.team) && typeof state.winner.title === 'string' && state.winner.title.length <= 500 && seatList(state.winner.seats)), 'resultado de partida incorrecto.');
  valid(state.step === 'finished' ? state.winner !== null : state.winner === null, 'el resultado no corresponde al estado de la partida.');
  return true;
}

export function createGame(assignments, options = {}) {
  assert(Array.isArray(assignments), 'El reparto debe ser una lista de cartas.');
  assert(assignments.length >= 8 && assignments.length <= 24, 'Deben jugar entre 8 y 24 personas, sin contar al narrador.');
  assert(assignments.every((role) => Object.hasOwn(NAMES, role)), 'El reparto contiene una carta no compatible.');
  for (const role of Object.keys(NAMES)) {
    if (!['villager', 'wolf'].includes(role)) {
      assert(assignments.filter((r) => r === role).length <= 1, `Solo puede haber una carta de ${NAMES[role]}.`);
    }
  }
  assert(assignments.some((r) => WOLVES.has(r)), 'Añade al menos un hombre lobo.');
  assert(assignments.some((r) => !WOLVES.has(r)), 'Añade al menos una persona del bando de la aldea.');
  if (assignments.includes('whitewolf')) {
    assert(assignments.includes('wolf'), 'El lobo albino necesita al menos otro hombre lobo.');
    assert(!assignments.includes('cupid'), 'Esta versión no combina Cupido con el lobo albino: sus objetivos pueden entrar en conflicto.');
  }
  let names;
  if (options.names !== undefined) {
    assert(Array.isArray(options.names) && options.names.length === assignments.length, 'Añade un nombre por cada asiento, en el mismo orden del círculo.');
    names = Array.from(options.names);
    assert(names.every((name) => typeof name === 'string'), 'Todos los nombres deben ser texto.');
    names = names.map((name) => name.trim().replace(/\s+/gu, ' '));
    assert(names.every((name) => name.length >= 1 && name.length <= 40), 'Cada nombre debe tener entre 1 y 40 caracteres.');
  }
  return {
    version: 1,
    players: assignments.map((role, i) => ({ seat: i + 1, ...(names ? { name: names[i] } : {}), role, alive: true })),
    phase: options.mayorEnabled ? 'day' : 'night',
    step: options.mayorEnabled ? 'mayor-election' : 'night-start',
    night: 1, day: 0, mayorEnabled: Boolean(options.mayorEnabled), mayor: null,
    lovers: [], potions: { heal: true, poison: true }, previousProtection: null,
    nightPlan: [], nightIndex: -1, nightData: {}, reveal: null,
    pendingEffects: [], activeEffect: null, resolutionAfter: null,
    lastDeaths: [], voteTally: {}, tiedSeats: [], voteRound: 1, winner: null,
    log: [{ type: 'start', text: `Partida preparada para ${assignments.length} asientos.` }],
  };
}

function mixedLovers(state) {
  return state.lovers.length === 2 && wolf(get(state, state.lovers[0])) !== wolf(get(state, state.lovers[1]));
}

function checkWinner(state) {
  const living = alive(state);
  if (!living.length) return { team: 'draw', title: 'No quedan supervivientes', seats: [] };
  if (mixedLovers(state) && living.length === 2 && state.lovers.every((n) => get(state, n).alive)) {
    return { team: 'lovers', title: 'Ganan los enamorados', seats: [...state.lovers] };
  }
  if (living.length === 1 && living[0].role === 'whitewolf') {
    return { team: 'whitewolf', title: 'Gana el lobo albino', seats: [living[0].seat] };
  }
  if (!living.some(wolf)) {
    return { team: 'village', title: 'Gana la aldea', seats: seats(state.players.filter((p) => !wolf(p) && !(mixedLovers(state) && state.lovers.includes(p.seat)))) };
  }
  // Con albino vivo continúa la lucha entre lobos hasta decidir su objetivo.
  if (living.every(wolf) && !living.some((p) => p.role === 'whitewolf')) {
    return { team: 'wolves', title: 'Ganan los hombres lobo', seats: seats(state.players.filter((p) => p.role === 'wolf' && !(mixedLovers(state) && state.lovers.includes(p.seat)))) };
  }
  return null;
}

function finishIfWon(state) {
  const winner = checkWinner(state);
  if (!winner) return false;
  state.winner = winner;
  state.phase = 'finished';
  state.step = 'finished';
  state.log.push({ type: 'winner', text: winner.title });
  return true;
}

function beginNight(state, first = false) {
  if (!first) state.night += 1;
  state.phase = 'night';
  state.step = 'night-start';
  state.nightPlan = [];
  state.nightIndex = -1;
  state.nightData = {};
  state.reveal = null;
  state.lastDeaths = [];
  state.tiedSeats = [];
}

function prepareNight(state) {
  state.nightData = { protected: null, wolfVictim: null, whiteVictim: null, poison: null, healed: false };
  const plan = [];
  if (state.night === 1 && actors(state, 'cupid').length) plan.push('cupid', 'lover-notify', 'lovers');
  if (actors(state, 'seer').length) plan.push('seer');
  if (actors(state, 'guard').length) plan.push('guard');
  if (alive(state).some(wolf)) plan.push('wolves');
  if (state.night % 2 === 0 && actors(state, 'whitewolf').length) plan.push('whitewolf');
  if (actors(state, 'witch').length) plan.push('witch');
  state.nightPlan = plan;
  state.nightIndex = -1;
  nextNightStep(state);
}

function nextNightStep(state) {
  state.nightIndex += 1;
  state.reveal = null;
  if (state.nightIndex < state.nightPlan.length) state.step = state.nightPlan[state.nightIndex];
  else resolveNight(state);
}

/** Marcar primero las muertes simultáneas; después propagar el vínculo. */
function eliminate(state, targets) {
  const deaths = [];
  const queue = [...new Set(targets.filter((n) => n !== null))];
  while (queue.length) {
    const seat = queue.shift();
    const player = get(state, seat);
    if (!player?.alive) continue;
    player.alive = false;
    deaths.push(seat);
    if (player.role === 'hunter') state.pendingEffects.push({ kind: 'hunter', seat });
    if (state.mayor === seat) state.pendingEffects.push({ kind: 'mayor-successor', seat });
    if (state.lovers.includes(seat)) queue.push(...state.lovers.filter((n) => n !== seat));
  }
  state.lastDeaths = deaths;
  if (deaths.length) state.log.push({ type: 'deaths', night: state.night, day: state.day, text: deathText(state, deaths), seats: deaths });
  return deaths;
}

function resolveNight(state) {
  const data = state.nightData;
  const packDeath = data.wolfVictim && !data.healed && data.protected !== data.wolfVictim ? data.wolfVictim : null;
  state.phase = 'day';
  state.day = state.night;
  state.resolutionAfter = 'day';
  eliminate(state, [packDeath, data.whiteVictim, data.poison]);
  state.step = 'dawn';
}

function continueResolution(state) {
  state.activeEffect = null;
  while (state.pendingEffects.length) {
    const effect = state.pendingEffects.shift();
    if (!alive(state).length) continue;
    state.activeEffect = effect;
    state.step = effect.kind;
    return;
  }
  if (finishIfWon(state)) return;
  if (state.resolutionAfter === 'night') beginNight(state);
  else state.step = actors(state, 'bear').length ? 'bear' : 'discussion';
}

function deathText(state, deaths) {
  if (!deaths.length) return 'Nadie ha sido eliminado.';
  return deaths.map((seat) => `${reference(state, seat, `El asiento ${seat}`)} queda eliminado y revela su carta: ${NAMES[get(state, seat).role]}.`).join(' ');
}

function bearResult(state) {
  const seat = actors(state, 'bear')[0];
  if (!seat) return { roars: false, neighbors: [] };
  const living = alive(state);
  const index = living.findIndex((p) => p.seat === seat);
  if (living.length < 2) return { roars: false, neighbors: [] };
  const neighbors = [...new Set([living[(index + living.length - 1) % living.length].seat, living[(index + 1) % living.length].seat])];
  return { roars: neighbors.some((n) => wolf(get(state, n))), neighbors };
}

export function currentStep(state) {
  validateGame(state);
  const living = alive(state);
  const everyone = seats(living);
  const base = { id: state.step, title: '', publicText: '', privateText: '', kind: 'continue', eligible: [], actors: [], min: 0, max: 0 };
  const step = (fields) => ({ ...base, ...fields });
  const select = (fields) => step({ kind: 'select', eligible: everyone, min: 1, max: 1, ...fields });
  switch (state.step) {
    case 'mayor-election': return select({ title: 'Elegir al alguacil', publicText: 'La aldea abre los ojos. Antes de dormir, elegid por votación a quien ejercerá de alguacil. Su voto contará doble y, si muere, nombrará a su sucesor.', privateText: 'Marca al ganador de la elección. El cargo se añade a su carta de personaje.' });
    case 'night-start': return step({ title: `Noche ${state.night} · La aldea duerme`, publicText: 'Cerrad los ojos. Empieza una nueva noche en la aldea. Mantened silencio y abrid los ojos solo cuando os llame.', privateText: 'Comprueba que todo el mundo tiene los ojos cerrados antes de continuar.' });
    case 'cupid': return select({ title: 'Cupido elige la pareja', actors: actors(state, 'cupid'), min: 2, max: 2, publicText: 'Cupido, abre los ojos. Señala a las dos personas que quedarán enamoradas durante toda la partida. Puedes ser una de ellas.', privateText: 'Registra exactamente dos personas distintas. Todavía no anuncies sus nombres ni números.' });
    case 'lover-notify': return step({ title: 'Avisar a los enamorados en silencio', actors: [...state.lovers], publicText: 'Cupido, cierra los ojos. Toda la aldea sigue dormida.', privateText: `Da una vuelta completa a la mesa y toca discretamente a ${list(state, state.lovers)}. No digas sus nombres, números ni cartas. Después continúa.` });
    case 'lovers': return step({ title: 'Los enamorados se reconocen', actors: [...state.lovers], publicText: 'Las dos personas a las que acabo de avisar, abrid los ojos y reconoced a vuestra pareja. No os mostréis las cartas. Volved a cerrar los ojos.', privateText: `Pareja: ${list(state, state.lovers)}. Si una muere, la otra muere inmediatamente; no pueden votarse entre sí.` });
    case 'guard': return select({ title: 'Protección de esta noche', actors: actors(state, 'guard'), min: 0, eligible: everyone.filter((n) => n !== state.previousProtection), optionalLabel: 'No proteger a nadie', publicText: 'Protector, abre los ojos. Señala a quien quieras proteger esta noche, incluida tu propia persona. No puedes repetir la protección de anoche. Cuando lo haya anotado, cierra los ojos.', privateText: state.previousProtection ? `Anoche protegió a ${list(state, [state.previousProtection])}; hoy no puede repetir. La protección solo evita la víctima de la manada, no el veneno ni el ataque propio del albino.` : 'Puede protegerse. La protección solo evita la víctima de la manada, no el veneno ni el ataque propio del albino.' });
    case 'seer': return select({ title: 'La vidente consulta una carta', actors: actors(state, 'seer'), eligible: everyone.filter((n) => !actors(state, 'seer').includes(n)), publicText: 'Vidente, abre los ojos. Señala a una persona viva cuya identidad quieras conocer y espera mi respuesta en silencio.', privateText: 'Selecciona a esa persona. La siguiente pantalla muestra la carta en privado.' });
    case 'seer-result': return step({ title: 'Respuesta privada a la vidente', actors: actors(state, 'seer'), reveal: { ...state.reveal }, publicText: 'Vidente, después de recibir la respuesta, cierra los ojos.', privateText: `Muestra solo a la vidente: ${reference(state, state.reveal.seat, `asiento ${state.reveal.seat}`)}, ${NAMES[state.reveal.role]}. No lo leas en voz alta. Oculta la respuesta antes de continuar.` });
    case 'wolves': return select({ title: 'La manada elige su víctima', actors: seats(living.filter(wolf)), eligible: seats(living.filter((p) => !wolf(p))), min: 0, optionalLabel: 'No hay acuerdo: nadie atacado', publicText: 'Hombres lobo, abrid los ojos y elegid juntos una víctima, señalándola en silencio. Si no os ponéis de acuerdo, no habrá víctima de la manada. Cuando lo haya anotado, cerrad los ojos.', privateText: 'Registra una única decisión consensuada. En esta versión no se permite que la manada elija a uno de sus propios lobos.' });
    case 'whitewolf': return select({ title: 'Turno del lobo albino', actors: actors(state, 'whitewolf'), eligible: seats(living.filter((p) => p.role === 'wolf')), min: 0, optionalLabel: 'No atacar a otro lobo', publicText: 'Lobo albino, abre los ojos. Esta noche puedes señalar a otro hombre lobo para eliminarlo. También puedes dejar pasar tu turno. Después, cierra los ojos.', privateText: 'Actúa en las noches 2, 4, 6… Su ataque es independiente: aquí no lo detienen la protección ni la poción de curación. Este criterio de aplicación está indicado en las reglas de la app.' });
    case 'witch': {
      const victim = state.nightData.wolfVictim;
      const canHeal = Boolean(state.potions.heal && victim);
      return step({ title: 'Las pociones de la bruja', kind: 'witch', actors: actors(state, 'witch'), eligible: everyone, victim, canHeal, canPoison: state.potions.poison, min: 0, max: 1,
        publicText: 'Bruja, abre los ojos. Te indicaré en silencio la víctima elegida por la manada, si la hay. Decide si quieres utilizar alguna de tus pociones disponibles. Después, cierra los ojos.',
        privateText: `${victim ? `Víctima de la manada: ${reference(state, victim, `asiento ${victim}`)}.` : 'La manada no ha elegido víctima.'} ${state.potions.heal ? 'Conserva la curación.' : 'Ya gastó la curación.'} ${state.potions.poison ? 'Conserva el veneno.' : 'Ya gastó el veneno.'} Puede gastar ambas la misma noche y curarse a sí misma. No comuniques la protección del protector ni el ataque del albino.` });
    }
    case 'dawn': return step({ title: `Día ${state.day} · Amanece`, publicText: `La aldea puede abrir los ojos. ${deathText(state, state.lastDeaths)} Las personas eliminadas guardan silencio durante el resto de la partida.`, privateText: 'Anuncia todas las eliminaciones indicadas, sin explicar su causa. Después se resolverán el cazador y la sucesión del alguacil si corresponde.', deaths: [...state.lastDeaths] });
    case 'hunter': return select({ title: 'Último disparo del cazador', actors: [state.activeEffect.seat], publicText: `El cazador ${reference(state, state.activeEffect.seat, `del asiento ${state.activeEffect.seat}`)} ha sido eliminado. Antes de retirarse, debe señalar a una persona viva para su último disparo.`, privateText: 'El cazador siempre dispara si quedan personas vivas. La partida no termina hasta resolver el disparo y las posibles muertes de enamorados.' });
    case 'death-announcement': return step({ title: 'Resolver las eliminaciones', publicText: deathText(state, state.lastDeaths), privateText: 'Revela las cartas de todas estas personas. Después se resolverá cualquier efecto pendiente.', deaths: [...state.lastDeaths] });
    case 'mayor-successor': return select({ title: 'Sucesión del alguacil', actors: [state.activeEffect.seat], publicText: `El alguacil ${reference(state, state.activeEffect.seat, `del asiento ${state.activeEffect.seat}`)} ha muerto. Antes de retirarse, elige a una persona viva para entregarle el cargo.`, privateText: 'El nuevo alguacil conservará su personaje y tendrá voto doble.' });
    case 'bear': {
      const result = bearResult(state);
      return step({ title: 'El aviso del oso', actors: actors(state, 'bear'), ...result, publicText: result.roars ? 'Esta mañana se escucha el gruñido de un oso en la aldea.' : 'Esta mañana no se escucha ningún gruñido de oso.', privateText: `Domador: ${list(state, actors(state, 'bear'))}. Vecinos que siguen vivos: ${list(state, result.neighbors)}. Se ignoran los asientos eliminados y se une el final del círculo con su principio. No reveles estas identidades.` });
    }
    case 'discussion': return step({ title: `Día ${state.day} · Debate`, publicText: 'La aldea puede debatir. Compartid vuestras sospechas y escuchad a los demás. Al terminar, todos los supervivientes votarán a la vez.', privateText: state.mayor ? `${reference(state, state.mayor, `El asiento ${state.mayor}`)} es el alguacil: su voto cuenta doble.` : 'No hay alguacil. Un empate provoca otra votación; un segundo empate deja el día sin eliminación.' });
    case 'vote':
    case 'revote': {
      const forbiddenTargets = {};
      const weights = {};
      for (const p of living) {
        weights[p.seat] = p.seat === state.mayor ? 2 : 1;
        forbiddenTargets[p.seat] = state.lovers.includes(p.seat) ? state.lovers.filter((n) => n !== p.seat) : [];
      }
      return step({ title: state.step === 'revote' ? 'Segunda votación' : 'Votación de la aldea', kind: 'vote', eligible: everyone, voters: everyone, weights, forbiddenTargets, min: 1, max: 1,
        publicText: `${state.step === 'revote' ? `Hubo empate entre ${list(state, state.tiedSeats)}. Repetimos la votación entre todos los supervivientes. Si persiste el empate, hoy no será eliminado nadie. ` : ''}A la señal, señalad todos a la vez a la persona que queréis eliminar. Las personas enamoradas no pueden votar contra su pareja.`,
        privateText: 'Registra un voto por cada persona viva, incluida la que tenga el cargo de alguacil: la app aplica su peso doble automáticamente. No hay abstenciones en este recuento.' });
    }
    case 'tie-break': return select({ title: 'El alguacil resuelve el empate', actors: [state.mayor], eligible: state.tiedSeats.filter((n) => !(state.lovers.includes(state.mayor) && state.lovers.includes(n) && n !== state.mayor)), publicText: `La votación ha empatado entre ${list(state, state.tiedSeats)}. Alguacil, indica cuál de estas personas será eliminada.`, privateText: 'Selecciona una de las personas empatadas. El alguacil tampoco puede elegir a su pareja.' });
    case 'vote-result': return step({ title: 'Resultado de la votación', publicText: state.lastDeaths.length ? deathText(state, state.lastDeaths) : 'La segunda votación también ha acabado en empate. Hoy no se elimina a nadie.', privateText: 'Antes de comenzar la siguiente noche se resolverán los efectos de cualquier muerte.', deaths: [...state.lastDeaths], tally: { ...state.voteTally } });
    case 'finished': return step({ title: state.winner.title, publicText: `${state.winner.title}. La partida ha terminado; ya podéis mostrar todas las cartas.`, privateText: 'Podéis revisar los asientos y preparar una partida nueva.', winner: clone(state.winner) });
    default: throw new Error(`Paso de partida desconocido: ${state.step}`);
  }
}

function validateTargets(action, step) {
  const targets = action.targets ?? [];
  assert(Array.isArray(targets), 'Selecciona los asientos mediante una lista.');
  assert(targets.length >= step.min && targets.length <= step.max, `Selecciona ${step.min === step.max ? step.min : `entre ${step.min} y ${step.max}`} asiento(s).`);
  assert(new Set(targets).size === targets.length, 'No puedes seleccionar el mismo asiento dos veces.');
  assert(targets.every((n) => Number.isInteger(n) && step.eligible.includes(n)), 'Hay un asiento que no puede elegirse en este paso.');
  return targets;
}

function applyVotes(state, action, step) {
  let tally;
  let summaryText;
  let logDetails;
  if (action.quickTargets !== undefined) {
    assert(action.votes === undefined, 'Elige votación rápida o recuento individual, no ambos a la vez.');
    const quick = validateTargets({ targets: action.quickTargets }, { eligible: step.eligible, min: 1, max: step.eligible.length });
    tally = Object.fromEntries(step.eligible.map((n) => [n, quick.includes(n) ? 1 : 0]));
    state.voteTally = tally;
    state.tiedSeats = [...quick];
    summaryText = `${step.id === 'revote' ? 'Segunda votación' : 'Votación'} (mano alzada): ${quick.length > 1 ? `empatan en cabeza ${list(state, quick)}.` : `mayoría contra ${list(state, quick)}.`}`;
    logDetails = { quickTargets: [...quick], tally };
  } else {
    const votes = action.votes;
    assert(votes && typeof votes === 'object' && !Array.isArray(votes), 'Registra un voto por cada persona viva.');
    assert(Object.keys(votes).length === step.voters.length, 'Debe haber exactamente un voto por cada persona viva.');
    tally = Object.fromEntries(step.eligible.map((n) => [n, 0]));
    for (const voter of step.voters) {
      assert(Object.hasOwn(votes, voter), `Falta el voto ${ofPlayer(state, voter)}.`);
      const target = votes[voter];
      assert(Number.isInteger(target) && step.eligible.includes(target), `El voto ${ofPlayer(state, voter)} debe señalar a una persona viva.`);
      assert(!step.forbiddenTargets[voter].includes(target), `${reference(state, voter, `El asiento ${voter}`)} no puede votar contra su pareja.`);
      tally[target] += step.weights[voter];
    }
    state.voteTally = tally;
    const highest = Math.max(...Object.values(tally));
    state.tiedSeats = step.eligible.filter((n) => tally[n] === highest);
    const ballot = step.voters.map((n) => `${reference(state, n, String(n))}→${reference(state, votes[n], String(votes[n]))}${step.weights[n] === 2 ? ' (doble)' : ''}`).join(', ');
    const result = Object.entries(tally).filter(([, count]) => count > 0).map(([seat, count]) => `${reference(state, Number(seat), seat)}: ${count}`).join(', ');
    summaryText = `${step.id === 'revote' ? 'Segunda votación' : 'Votación'}: ${ballot}. Recuento: ${result}. ${state.tiedSeats.length > 1 ? `Empatan ${list(state, state.tiedSeats)}.` : `Resultado: ${list(state, state.tiedSeats)}.`}`;
    logDetails = { votes, tally };
  }
  recordDecision(state, step.id, summaryText, logDetails);
  if (state.tiedSeats.length === 1) {
    state.resolutionAfter = 'night';
    eliminate(state, state.tiedSeats);
    state.step = 'vote-result';
  } else if (state.mayor && get(state, state.mayor)?.alive) {
    state.step = 'tie-break';
  } else if (step.id === 'vote') {
    state.voteRound = 2;
    state.step = 'revote';
  } else {
    state.lastDeaths = [];
    state.resolutionAfter = 'night';
    state.step = 'vote-result';
    state.log.push({ type: 'vote-tie', day: state.day, text: 'Dos votaciones empatadas: no hay eliminación.' });
  }
}

export function applyAction(inputState, action = {}) {
  assert(action && typeof action === 'object' && !Array.isArray(action), 'La decisión no tiene un formato válido.');
  const step = currentStep(inputState);
  assert(step.id !== 'finished', 'La partida ya ha terminado.');
  const state = clone(inputState);
  const targets = step.kind === 'select' ? validateTargets(action, step) : [];
  if (step.kind === 'vote') {
    applyVotes(state, action, step);
    return state;
  }
  switch (step.id) {
    case 'mayor-election':
      recordDecision(state, step.id, `${reference(state, targets[0], `El asiento ${targets[0]}`)} gana la elección de alguacil.`, { targets });
      state.mayor = targets[0]; beginNight(state, true); break;
    case 'night-start':
      recordDecision(state, step.id, 'La aldea duerme; comienza el turno nocturno.');
      prepareNight(state); break;
    case 'cupid':
      recordDecision(state, step.id, `Cupido (${list(state, step.actors)}) enlaza a ${list(state, targets)}.`, { targets });
      state.lovers = targets; nextNightStep(state); break;
    case 'lover-notify':
      recordDecision(state, step.id, `Se avisa en silencio a los enamorados: ${list(state, state.lovers)}.`);
      nextNightStep(state); break;
    case 'lovers':
      recordDecision(state, step.id, 'Los enamorados se reconocen sin mostrar sus cartas.');
      nextNightStep(state); break;
    case 'guard':
      recordDecision(state, step.id, targets.length ? `El protector (${list(state, step.actors)}) protege ${toPlayer(state, targets[0])}.` : `El protector (${list(state, step.actors)}) no protege a nadie.`, { targets });
      state.nightData.protected = targets[0] ?? null; state.previousProtection = targets[0] ?? null; nextNightStep(state); break;
    case 'seer':
      recordDecision(state, step.id, `La vidente (${list(state, step.actors)}) consulta ${reference(state, targets[0], `el asiento ${targets[0]}`)}: ${NAMES[get(state, targets[0]).role]}.`, { targets, role: get(state, targets[0]).role });
      state.reveal = { seat: targets[0], role: get(state, targets[0]).role }; state.step = 'seer-result'; break;
    case 'seer-result':
      recordDecision(state, step.id, 'La vidente recibe su respuesta privada y vuelve a dormir.');
      nextNightStep(state); break;
    case 'wolves':
      recordDecision(state, step.id, targets.length ? `La manada (${list(state, step.actors)}) elige como víctima ${toPlayer(state, targets[0])}.` : `La manada (${list(state, step.actors)}) no alcanza un acuerdo: no ataca a nadie.`, { targets });
      state.nightData.wolfVictim = targets[0] ?? null; nextNightStep(state); break;
    case 'whitewolf':
      recordDecision(state, step.id, targets.length ? `El albino (${list(state, step.actors)}) ataca al lobo ${reference(state, targets[0], `del asiento ${targets[0]}`)}.` : `El albino (${list(state, step.actors)}) no utiliza su ataque independiente.`, { targets });
      state.nightData.whiteVictim = targets[0] ?? null; nextNightStep(state); break;
    case 'witch': {
      const heal = action.heal ?? false;
      const poison = action.poison ?? null;
      assert(typeof heal === 'boolean', 'La decisión de curación debe ser sí o no.');
      assert(!heal || step.canHeal, 'No queda poción curativa disponible o no hay víctima de la manada.');
      assert(poison === null || (step.canPoison && Number.isInteger(poison) && step.eligible.includes(poison)), 'La poción venenosa no está disponible o su objetivo no es válido.');
      recordDecision(state, step.id, `Bruja (${list(state, step.actors)}): ${heal ? `cura ${toPlayer(state, step.victim)}` : 'no usa curación'}; ${poison !== null ? `envenena ${toPlayer(state, poison)}` : 'no usa veneno'}.`, { heal, poison, victim: step.victim });
      if (heal) { state.potions.heal = false; state.nightData.healed = true; }
      if (poison !== null) { state.potions.poison = false; state.nightData.poison = poison; }
      nextNightStep(state);
      break;
    }
    case 'dawn':
      recordDecision(state, step.id, state.lastDeaths.length ? `Se anuncian las muertes de la noche: ${list(state, state.lastDeaths)}.` : 'Amanece sin personas eliminadas.');
      continueResolution(state); break;
    case 'death-announcement':
      recordDecision(state, step.id, `Se comunican las nuevas eliminaciones: ${list(state, state.lastDeaths)}.`);
      continueResolution(state); break;
    case 'vote-result':
      recordDecision(state, step.id, state.lastDeaths.length ? `Se confirma la eliminación por voto de ${list(state, state.lastDeaths)}.` : 'Se confirma un segundo empate: nadie queda eliminado.');
      continueResolution(state); break;
    case 'hunter':
      recordDecision(state, step.id, `El cazador (${list(state, step.actors)}) dispara ${toPlayer(state, targets[0])}.`, { targets });
      eliminate(state, targets); state.step = 'death-announcement'; break;
    case 'mayor-successor':
      recordDecision(state, step.id, `El alguacil ${reference(state, state.activeEffect.seat, `del asiento ${state.activeEffect.seat}`)} designa sucesor ${toPlayer(state, targets[0])}.`, { targets });
      state.mayor = targets[0]; continueResolution(state); break;
    case 'bear': {
      const warning = bearResult(state);
      recordDecision(state, step.id, `El oso ${warning.roars ? 'gruñe' : 'no gruñe'}. Domador: ${list(state, step.actors)}; vecinos vivos: ${list(state, warning.neighbors)}.`, warning);
      state.step = 'discussion'; break;
    }
    case 'discussion':
      recordDecision(state, step.id, 'Termina el debate y se abre la votación.');
      state.step = 'vote'; state.voteRound = 1; state.voteTally = {}; state.tiedSeats = []; break;
    case 'tie-break':
      assert(!(state.lovers.includes(state.mayor) && state.lovers.includes(targets[0]) && targets[0] !== state.mayor), 'El alguacil no puede elegir a su pareja.');
      recordDecision(state, step.id, `El alguacil (${list(state, step.actors)}) deshace el empate eligiendo ${toPlayer(state, targets[0])}.`, { targets });
      state.resolutionAfter = 'night'; eliminate(state, targets); state.step = 'vote-result'; break;
    default: throw new Error(`No se puede resolver el paso ${step.id}.`);
  }
  return state;
}
