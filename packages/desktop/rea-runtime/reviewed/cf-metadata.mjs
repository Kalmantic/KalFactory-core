/** Root-approved narrow OS metadata exception; never serialize the supplied value.
 * @param {unknown} value */
export function validOptionalCfMetadata(value) {
  return (
    value === undefined ||
    (typeof value === "string" &&
      value.length <= 56 &&
      !/\s/.test(value) &&
      !value.includes("\0") &&
      (/^0x[0-9a-f]{1,16}:0x[0-9a-f]{1,16}:0x[0-9a-f]{1,16}$/i.test(value) ||
        /^0x[0-9a-f]{1,16}:0:0$/i.test(value)))
  );
}
