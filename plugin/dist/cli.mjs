#!/usr/bin/env node
import {
  main
} from "./chunk-SODRVP34.mjs";
import "./chunk-OI46XO2V.mjs";
import "./chunk-E43EIXDP.mjs";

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
