#!/usr/bin/env node
import {
  main
} from "./chunk-FGLGG3EL.mjs";
import "./chunk-GLOP3E6C.mjs";
import "./chunk-54NELDA2.mjs";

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
