#!/usr/bin/env node
import {
  main
} from "./chunk-PRVJKK7N.mjs";
import "./chunk-TIR36IGP.mjs";
import "./chunk-FTZWH7AN.mjs";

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
