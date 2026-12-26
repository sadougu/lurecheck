#!/usr/bin/env node
import {
  main
} from "./chunk-YTG3NG5K.mjs";
import "./chunk-JNXUVFRA.mjs";
import "./chunk-5KIZ3EPF.mjs";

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
