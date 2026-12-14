import { describe, expect, it } from 'vitest';
import { DIALECTS, tokenize } from './lexer';

const dialect = (name: string) => DIALECTS.find((d) => d.name === name)!;
const words = (sql: string, d: string) =>
  tokenize(sql, dialect(d))
    .filter((t) => t.kind === 'word')
    .map((t) => t.value);

describe('tokenize', () => {
  it('skips Postgres tagged dollar quotes and E-strings', () => {
    expect(words("SELECT $fn$ drop $fn$, E'it\\'s delete' AS x", 'postgres')).toEqual(['SELECT', 'AS', 'X']);
    expect(words('SELECT a$b FROM t', 'postgres')).toEqual(['SELECT', 'A$B', 'FROM', 'T']);
  });

  it('skips Snowflake $$ strings and // comments', () => {
    expect(words('SELECT $$ drop $$ AS x // delete\nFROM t', 'snowflake')).toEqual([
      'SELECT',
      'AS',
      'X',
      'FROM',
      'T',
    ]);
  });

  it('skips SQL Server [bracket] identifiers with ]] escapes and nested comments', () => {
    expect(words('SELECT [delete]]x] /* a /* b */ drop */ FROM t', 'mssql')).toEqual(['SELECT', 'FROM', 'T']);
  });

  it('lexes the content of MySQL executable comments as code', () => {
    expect(words('SELECT 1 /*!50000 DROP */ /* plain drop */', 'mysql')).toEqual(['SELECT', 'DROP']);
    expect(words('SELECT 1 /*M! DROP */', 'mysql')).toEqual(['SELECT', 'DROP']);
  });

  it('applies the MySQL rule that -- needs whitespace to start a comment', () => {
    expect(words('SELECT 1--drop\n', 'mysql')).toEqual(['SELECT', 'DROP']);
    expect(words('SELECT 1-- drop\n', 'mysql')).toEqual(['SELECT']);
    expect(words('SELECT 1 --', 'mysql')).toEqual(['SELECT']);
  });

  it('treats unterminated strings and comments as running to the end', () => {
    expect(words("SELECT 'abc drop", 'postgres')).toEqual(['SELECT']);
    expect(words('SELECT /* drop', 'postgres')).toEqual(['SELECT']);
    expect(words('SELECT $x$ drop', 'postgres')).toEqual(['SELECT']);
  });

  it('records token offsets and semicolons', () => {
    const t = tokenize('SELECT 1;', dialect('postgres'));
    expect(t.map((x) => [x.kind, x.start, x.end])).toEqual([
      ['word', 0, 6],
      ['other', 7, 8],
      ['semicolon', 8, 9],
    ]);
  });
});

describe('tokenize — placeholders', () => {
  it('emits one placeholder token with the lower-cased trimmed name', () => {
    for (const d of DIALECTS) {
      const t = tokenize("SELECT {{ Window_Start }}, '{{x}}'", d);
      expect(t.filter((x) => x.kind === 'placeholder')).toEqual([{ kind: 'placeholder', value: 'window_start', start: 7, end: 25 }]);
    }
  });
});
