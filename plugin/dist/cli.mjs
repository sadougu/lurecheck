#!/usr/bin/env node
import {
  main
} from "./chunk-KKORY6DD.mjs";
import "./chunk-QEAOZADU.mjs";
import "./chunk-DSHSCWPJ.mjs";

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
