#!/usr/bin/env node
import {
  main
} from "./chunk-AFOHSYOB.mjs";
import "./chunk-KY77Q7DE.mjs";
import "./chunk-QTDX23C3.mjs";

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
