package utils

// allowedWords is generated so it tracks the words CLI and GAF actually log; see ../tools/gen-allowed-words.
//go:generate go run ../tools/gen-allowed-words/main.go -output allowed_words_generated.go

import (
	"slices"
	"strings"

	"github.com/snyk/go-application-framework/pkg/configuration"
	"github.com/snyk/go-application-framework/pkg/logging"

	"github.com/snyk/cli/cliv2/internal/identityenv"
)

const (
	MIN_ARG_LENGTH = 5
	FLAG_PREFIX    = "-"
)

// A supplied machine id that the application rejects is never shown as one, so it may be a misplaced secret.
var credentialEnvVarNames = append(identityenv.Vars(), configuration.MACHINE_ID)

var nonSecretFlags = []string{"--target-reference", "--command", "--detection-depth", "--project-lifecycle"}

func GetUnknownParameters(osArgs []string, envVars []string, knownCommands []string) []string {
	argsOneString := strings.Join(withoutNonSecretFlagValues(osArgs), " ")
	if credentialEnvVars := slices.DeleteFunc(slices.Clone(envVars), isNotCredentialEnvVar); len(credentialEnvVars) > 0 {
		argsOneString = argsOneString + " --" + strings.Join(credentialEnvVars, " --")
	}

	argsOneString = strings.ReplaceAll(argsOneString, "=", " ")
	argsSplitAgain := strings.Split(argsOneString, " ")

	argValues := []string{}
	for _, arg := range argsSplitAgain {
		word := strings.TrimFunc(arg, isDelimiterRune)
		isFlag := strings.HasPrefix(arg, FLAG_PREFIX)
		isKnownCommand := slices.Contains(knownCommands, arg) || slices.Contains(knownCommands, word)
		isAllowedWord := allowedWords[strings.ToLower(word)]
		isPotentiallySensitive := len(word) >= MIN_ARG_LENGTH
		if !isFlag && !isKnownCommand && !isAllowedWord && isPotentiallySensitive {
			// Both forms, because the log may contain the value with or without its punctuation, and the scrubber applies longer terms first.
			argValues = append(argValues, arg, word)
		}
	}

	slices.Sort(argValues)
	argValues = slices.Compact(argValues)

	return argValues
}

func withoutNonSecretFlagValues(osArgs []string) []string {
	result := make([]string, 0, len(osArgs))
	valueFollows := false
	for i, arg := range osArgs {
		if arg == "--" {
			return append(result, osArgs[i:]...)
		}
		if valueFollows && !strings.HasPrefix(arg, FLAG_PREFIX) {
			valueFollows = false
			continue
		}
		name, _, hasValue := strings.Cut(arg, "=")
		if !slices.Contains(nonSecretFlags, name) {
			valueFollows = false
			result = append(result, arg)
			continue
		}
		valueFollows = !hasValue
		result = append(result, name)
	}
	return result
}

func isNotCredentialEnvVar(envVar string) bool {
	name, _, _ := strings.Cut(envVar, "=")
	if slices.ContainsFunc(credentialEnvVarNames, func(known string) bool { return strings.EqualFold(known, name) }) {
		return false
	}
	lowerName := strings.ToLower(name)
	return !slices.ContainsFunc(logging.CREDENTIAL_FIELD_NAMES, func(part string) bool { return strings.Contains(lowerName, part) })
}

// Only prose and JSON delimiters, because other symbols may be part of a secret and must keep it above the minimum length.
func isDelimiterRune(r rune) bool {
	return strings.ContainsRune(`"',:;.()[]{}`, r)
}
