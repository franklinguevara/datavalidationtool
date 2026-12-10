/**
 * The Oracle engine is on unless DVT_ENABLE_ORACLE is false or 0 (D-103: hidden only until
 * implemented, SPEC §6.1). No driver import, so pages can ask without loading oracledb.
 */
export const oracleEnabled = () => !['false', '0'].includes((process.env.DVT_ENABLE_ORACLE ?? '').trim().toLowerCase());
