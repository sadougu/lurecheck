#!/usr/bin/env node
import {
  main
} from "./chunk-G2W3SOVK.mjs";
import "./chunk-DA2ZXGL5.mjs";
import "./chunk-OLURG52Y.mjs";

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
