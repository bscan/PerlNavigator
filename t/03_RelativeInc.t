use strict;
use warnings;
use Cwd qw( getcwd );
use File::Path qw( mkpath );
use File::Spec;
use File::Temp qw( tempdir );
use FindBin qw( $Bin );
use Test::More import => [qw( done_testing is ok )];

# Regression test: a relative @INC entry (use lib 'lib', PERL5LIB=lib, etc) makes perl report
# relative filenames. The server needs absolute paths, otherwise navigation silently fails.
# Runs perl in a subprocess, like the server does, since what is already loaded matters.

my $inquisitor = File::Spec->rel2abs("$Bin/../server/src/perl");
my $startDir   = getcwd();
my $dir        = tempdir( CLEANUP => 1 );
chdir $dir or die "Can't chdir to $dir: $!";
$dir = getcwd(); # Symlinks resolved, to match what rel2abs returns

mkpath("lib/Foo");
write_file("lib/Foo/Bar.pm", <<'PM');
package Foo::Bar;
sub hello { return 1 }
package Foo::Other;
sub other { return 1 }
1;
PM
write_file("relative.pl", "use lib 'lib';\nuse Foo::Bar;\n");
write_file("plain.pl", "my \$x = 1;\n");

my $expected = File::Spec->catfile($dir, 'lib', 'Foo', 'Bar.pm');
my $files = tagged_files("relative.pl");

foreach my $symbol ('Foo::Bar', 'Foo::Bar::hello', 'Foo::Other::other') {
    my $file = $files->{$symbol};
    is( defined $file ? File::Spec->canonpath($file) : undef, $expected, "$symbol has an absolute path" );
}

# Inquisitor must not load modules before checking what the user's code has loaded
my $plain = tagged_files("plain.pl");
ok( !exists $plain->{'File::Spec'}, 'File::Spec is not reported when the script does not load it' );
ok( !exists $plain->{'Cwd'}, 'Cwd is not reported when the script does not load it' );

# User code can replace the functions we rely on. We should lose the absolute path, not all of the tags.
write_file("broken.pl", <<'PL');
use lib 'lib';
use Foo::Bar;
use Cwd;
use File::Spec;
BEGIN { no warnings; no strict 'refs'; *{"$_"} = sub { die "broken" } for ('Cwd::getcwd', 'Cwd::cwd', 'File::Spec::Unix::rel2abs', 'File::Spec::Win32::rel2abs'); }
PL
my $broken = tagged_files("broken.pl");
ok( exists $broken->{'Foo::Bar::hello'}, 'Tags survive user code that breaks Cwd and File::Spec' );

chdir $startDir; # Allow the temp directory to be removed

done_testing;

sub write_file {
    my ($name, $content) = @_;
    open my $fh, '>', $name or die "Can't write $name: $!";
    print $fh $content;
    close $fh;
}

sub tagged_files {
    my $script = shift;
    local $ENV{'PERLNAVIGATORTEST'};
    delete $ENV{'PERLNAVIGATORTEST'};
    my $output = `"$^X" "-I$inquisitor" -MInquisitor -c $script`;
    my %found;
    foreach my $line (split /\r?\n/, $output) {
        my @pieces = split /\t/, $line, -1;
        $found{ $pieces[0] } = $pieces[3] if @pieces == 7;
    }
    return \%found;
}
