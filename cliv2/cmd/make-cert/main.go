package main

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"log"
	"math/big"
	"net"
	"os"
	"path"
	"strings"
	"time"

	"github.com/snyk/cli/cliv2/internal/utils"
	"github.com/snyk/go-application-framework/pkg/networking/certs"
)

func main() {
	certName := os.Args[1]
	// The output directory is optional and defaults to the current directory.
	outDir := "."
	if len(os.Args) > 2 {
		outDir = os.Args[2]
	}

	debugLogger := log.Default()

	snykDNSNamesStr := os.Getenv("SNYK_DNS_NAMES")
	var snykDNSNames []string
	fmt.Println("SNYK_DNS_NAMES:", snykDNSNamesStr)
	if snykDNSNamesStr != "" {
		snykDNSNames = strings.Split(snykDNSNamesStr, ",")
	} else {
		// We use app.dev.snyk.io for development
		snykDNSNames = []string{"snyk.io", "*.snyk.io", "*.dev.snyk.io"}
	}

	debugLogger.Println("certificate name:", certName)
	debugLogger.Println("SNYK_DNS_NAMES:", snykDNSNames)

	certPEMBlockBytes, keyPEMBlockBytes, err := makeCert(certName, snykDNSNames, debugLogger)
	if err != nil {
		log.Fatal(err)
	}

	// certString := certPEMBytesBuffer.String()
	certPEMString := string(certPEMBlockBytes)
	keyPEMString := string(keyPEMBlockBytes)

	keyAndCert := keyPEMString + certPEMString

	// write to file
	certFilePath := path.Join(outDir, certName+".crt")
	keyFilePath := path.Join(outDir, certName+".key")
	joinedPemFilePath := path.Join(outDir, certName+".pem") // key and cert in one file - used by mitmproxy

	_ = utils.WriteToFile(certFilePath, certPEMString)
	_ = utils.WriteToFile(keyFilePath, keyPEMString)
	_ = utils.WriteToFile(joinedPemFilePath, keyAndCert)
}

// makeCert creates a self-signed certificate for the given names. Names that parse as IP addresses become IP SANs,
// which a client needs to verify a URL such as https://192.0.2.1. Without IP names it defers to the framework helper,
// so existing callers get the same certificate as before.
func makeCert(certName string, names []string, debugLogger *log.Logger) (certPEM, keyPEM []byte, err error) {
	var dnsNames []string
	var ips []net.IP
	for _, name := range names {
		if ip := net.ParseIP(name); ip != nil {
			ips = append(ips, ip)
			continue
		}
		dnsNames = append(dnsNames, name)
	}
	if len(ips) == 0 {
		return certs.MakeSelfSignedCert(certName, dnsNames, debugLogger)
	}

	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return nil, nil, err
	}
	template := x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: certName},
		NotBefore:             time.Now(),
		NotAfter:              time.Now().Add(time.Hour * 24 * 365),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment | x509.KeyUsageKeyAgreement | x509.KeyUsageCertSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IsCA:                  true,
		DNSNames:              dnsNames,
		IPAddresses:           ips,
	}
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &privateKey.PublicKey, privateKey)
	if err != nil {
		return nil, nil, err
	}
	var certBuf, keyBuf bytes.Buffer
	if err = pem.Encode(&certBuf, &pem.Block{Type: "CERTIFICATE", Bytes: der}); err != nil {
		return nil, nil, err
	}
	if err = pem.Encode(&keyBuf, &pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(privateKey)}); err != nil {
		return nil, nil, err
	}
	debugLogger.Println("makeCert added DNS names", dnsNames, "and IP addresses", ips)
	return certBuf.Bytes(), keyBuf.Bytes(), nil
}
