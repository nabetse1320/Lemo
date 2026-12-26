// Último filtro de lo que Lemo apunta por su cuenta (recuerdos y diario). El modelo ya tiene la orden de no
// incluir datos privados; esto descarta lo que se le escape.

/** Un valor que parece una clave, un número de cuenta o un teléfono. */
const VALUE = /\d[\d\s.-]{10,}\d|-----BEGIN|\bsk-[\w-]{10}|\b(?=\w*\d)(?=\w*[a-z])\w{24,}\b/i;
const TOPIC =
  /\b(?:contrasen\w*|password\w*|passcode|pin|cvv|tokens?|api key|iban|clave\w* (?:de|del|es|api|secreta|privada)|codigo de (?:verificacion|seguridad|acceso)|tarjeta de (?:credito|debito)|(?:cuenta|numero) (?:bancari\w*|de cuenta|de tarjeta))\b/;

export function hasSecretValue(text: string): boolean {
  return VALUE.test(text);
}

export function isPrivate(text: string): boolean {
  return VALUE.test(text) || TOPIC.test(text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase());
}
