#!/usr/bin/env node
import {
  main
} from "./chunk-PQQUBN3R.mjs";
import "./chunk-J4J5VN4T.mjs";
import "./chunk-AMSKOCFL.mjs";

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
