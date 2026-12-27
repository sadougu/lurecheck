#!/usr/bin/env node
import {
  main
} from "./chunk-NACNJ7ND.mjs";
import "./chunk-H7RBMOTM.mjs";
import "./chunk-PEYPJ3RA.mjs";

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
