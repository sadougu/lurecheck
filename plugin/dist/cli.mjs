#!/usr/bin/env node
import {
  main
} from "./chunk-OUM7TTRC.mjs";
import "./chunk-PPD5T62V.mjs";
import "./chunk-UVT5IMH6.mjs";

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
