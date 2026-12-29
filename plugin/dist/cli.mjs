#!/usr/bin/env node
import {
  main
} from "./chunk-NJSUET2A.mjs";
import "./chunk-RUBMOE2S.mjs";
import "./chunk-6F7PL47B.mjs";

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
