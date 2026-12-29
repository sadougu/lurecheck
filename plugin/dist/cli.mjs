#!/usr/bin/env node
import {
  main
} from "./chunk-3N5KZ6EX.mjs";
import "./chunk-BECER4J2.mjs";
import "./chunk-MDKWUJQE.mjs";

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
