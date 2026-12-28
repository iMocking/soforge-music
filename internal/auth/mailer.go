package auth

import (
	"bytes"
	"context"
	"crypto/tls"
	"fmt"
	"html/template"
	"log/slog"
	"net"
	"net/smtp"
	"strings"
	"time"

	"github.com/soforge/soforge-music/internal/config"
)

// Mailer 抽成接口，测试与「SMTP 还没配」的本地开发都能跑通登录链路。
type Mailer interface {
	Send(ctx context.Context, to, subject, html string) error
}

type SMTPMailer struct {
	cfg  config.SMTP
	dial func(ctx context.Context, addr string) (net.Conn, error)
}

const codeTemplate = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#111">
<p>你的 <strong>{{.App}}</strong> 登录验证码是：</p>
<p style="font-size:28px;letter-spacing:6px;font-weight:700">{{.Code}}</p>
<p>{{.Minutes}} 分钟内有效。如果不是你本人操作，请忽略这封邮件。</p>
</body></html>`

func NewSMTP(cfg config.SMTP) *SMTPMailer { return &SMTPMailer{cfg: cfg} }

func (m *SMTPMailer) security() string {
	s := strings.ToLower(m.cfg.Security)
	switch s {
	case "ssl", "starttls", "none":
		return s
	}
	if m.cfg.Port == 465 {
		return "ssl"
	}
	return "starttls"
}

func (m *SMTPMailer) Send(ctx context.Context, to, subject, html string) error {
	if m.cfg.Host == "" || strings.HasPrefix(m.cfg.Username, "your_") {
		return fmt.Errorf("smtp 未配置：请填写 config 的 smtp.host/username/password（或使用 mail_log_sender=true 观察验证码）")
	}
	data := strings.Join([]string{
		"From: " + m.cfg.FromEmail,
		"To: " + to,
		"Subject: " + subject,
		"MIME-Version: 1.0",
		"Content-Type: text/html; charset=UTF-8",
		"",
		html,
	}, "\r\n")

	addr := net.JoinHostPort(m.cfg.Host, fmt.Sprint(m.cfg.Port))
	auth := smtp.PlainAuth("", m.cfg.Username, m.cfg.Password, m.cfg.Host)

	dialer := &net.Dialer{Timeout: 15 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return fmt.Errorf("dial smtp: %w", err)
	}
	host, _, _ := net.SplitHostPort(addr)
	client, err := smtp.NewClient(conn, host)
	if err != nil {
		_ = conn.Close()
		return fmt.Errorf("smtp client: %w", err)
	}
	defer func() { _ = client.Quit() }()

	if m.security() == "ssl" {
		// 465 端口是隐式 TLS，握手必须发生在 EHLO 之前。
		tlsConn := tls.Client(conn, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			return fmt.Errorf("smtp tls handshake: %w", err)
		}
		client, err = smtp.NewClient(tlsConn, host)
		if err != nil {
			return fmt.Errorf("smtp client over tls: %w", err)
		}
		defer func() { _ = client.Quit() }()
	} else if ok, _ := client.Extension("STARTTLS"); ok && m.security() == "starttls" {
		if err := client.StartTLS(&tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}); err != nil {
			return fmt.Errorf("starttls: %w", err)
		}
	}
	if ok, _ := client.Extension("AUTH"); ok {
		if err := client.Auth(auth); err != nil {
			return fmt.Errorf("smtp auth: %w", err)
		}
	}
	if err := client.Mail(m.cfg.FromEmail); err != nil {
		return fmt.Errorf("mail from: %w", err)
	}
	if err := client.Rcpt(to); err != nil {
		return fmt.Errorf("rcpt to: %w", err)
	}
	w, err := client.Data()
	if err != nil {
		return fmt.Errorf("data: %w", err)
	}
	if _, err := w.Write([]byte(data)); err != nil {
		_ = w.Close()
		return fmt.Errorf("write body: %w", err)
	}
	return w.Close()
}

func RenderCodeEmail(app, code string, minutes int) (string, error) {
	tpl, err := template.New("code").Parse(codeTemplate)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := tpl.Execute(&buf, struct {
		App     string
		Code    string
		Minutes int
	}{app, code, minutes}); err != nil {
		return "", err
	}
	return buf.String(), nil
}

// LogMailer 只在开发环境用：验证码进日志而不是进邮箱。
type LogMailer struct{ Log *slog.Logger }

func (m LogMailer) Send(ctx context.Context, to, subject, _ string) error {
	m.Log.Info("邮件（未真实投递）", "to", to, "subject", subject)
	return nil
}
