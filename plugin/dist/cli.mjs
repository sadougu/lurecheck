#!/usr/bin/env node
import {
  main
} from "./chunk-SFWGD7QF.mjs";
import "./chunk-YYLD7Z3P.mjs";
import "./chunk-C2BZIK4V.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
