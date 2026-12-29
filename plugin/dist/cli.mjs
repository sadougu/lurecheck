#!/usr/bin/env node
import {
  main
} from "./chunk-QYNVGYQS.mjs";
import "./chunk-CAXKWJEP.mjs";
import "./chunk-B55ZYQ2N.mjs";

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
