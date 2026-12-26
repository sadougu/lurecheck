#!/usr/bin/env node
import {
  main
} from "./chunk-73BXTM4Y.mjs";
import "./chunk-DJAVLKCE.mjs";
import "./chunk-P3IYAK4B.mjs";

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
