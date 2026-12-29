#!/usr/bin/env node
import {
  main
} from "./chunk-RLRMF6AZ.mjs";
import "./chunk-AEULB7ME.mjs";
import "./chunk-6IIAVEB3.mjs";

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
