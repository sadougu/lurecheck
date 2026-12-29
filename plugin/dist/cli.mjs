#!/usr/bin/env node
import {
  main
} from "./chunk-NMAVHSRY.mjs";
import "./chunk-6BYZTI6H.mjs";
import "./chunk-S5ML74DF.mjs";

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
