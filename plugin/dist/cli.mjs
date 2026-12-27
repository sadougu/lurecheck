#!/usr/bin/env node
import {
  main
} from "./chunk-3O6Q6ZZO.mjs";
import "./chunk-SVBZFTPG.mjs";
import "./chunk-KCO3K7T3.mjs";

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
