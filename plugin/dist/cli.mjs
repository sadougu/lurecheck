#!/usr/bin/env node
import {
  main
} from "./chunk-7EGRMLSK.mjs";
import "./chunk-J3YWRQKO.mjs";
import "./chunk-B4PQPR5O.mjs";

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
