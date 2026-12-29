#!/usr/bin/env node
import {
  main
} from "./chunk-26EF5XXR.mjs";
import "./chunk-MIC5LM2N.mjs";
import "./chunk-7AHPQPPJ.mjs";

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
